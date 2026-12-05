// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";
import {RSA} from "@openzeppelin/contracts/utils/cryptography/RSA.sol";

/// @title TpmTrust
/// @notice Ties a machine's signed receipts to one physical TPM chip, checked entirely on chain.
///
/// 1. `verifyEk`: the chip's endorsement-key certificate must be signed (ECDSA P-256 / SHA-256) by a
///    root the admin trusts (Nuvoton TPM Root CA 2110). Certificates are public, so this alone
///    proves nothing about the caller; it only establishes what a genuine EK looks like.
/// 2. `challenge` / `reveal`: an independent challenger encrypts a secret to that EK with
///    TPM2_MakeCredential, bound to the TPM name of a receipt key, and commits to H(secret). Only
///    a TPM holding the EK private key and that exact key can recover the secret. `reveal` then
///    recomputes the name from the supplied public area, requires the key to be a non-exportable
///    signing key (fixedTPM, fixedParent, sensitiveDataOrigin, sign; not restricted, not decrypt),
///    and stores its RSA modulus. `revealSeed` lets the challenger publish the MakeCredential seed
///    afterwards so anyone can recompute the encryption off chain.
/// 3. `pledge`: one chip backs one bond. The pledge is signed by the receipt key, so nobody else
///    can burn a chip's single slot, and it is keyed by the EK hash, not by the receipt key
///    (a TPM can create unlimited keys).
/// 4. `settleBatch`: only the pledged bond may consume batches, each signed by the receipt key.
/// 5. Moving on: a pledge here is permanent, so a chip that backed a matured bond can only back a new one through a
///    new registry. A registry names its `predecessor` and refuses a pledge while any earlier registry in that line
///    holds the chip for a bond that is not paid off (every coupon paid, no arrears). Without this, a second registry
///    would quietly break "one chip, one bond".
///
/// What this does not prove: that the revenue behind a batch is real, which software produced it,
/// or that the challenger was honest. A challenger colluding with the operator can bind a software
/// key; the revealed seed makes that detectable, not impossible. Nor does rule 5 stop anyone from deploying a registry
/// with no predecessor: it only holds for the line of registries a lender chooses to trust, which it checks by reading
/// `predecessor`.
/// What a registry reads from a bond to decide whether it still holds a chip (BondServicer has all three).
interface IBondStatus {
    function couponsDone() external view returns (uint256);
    function couponCount() external view returns (uint256);
    function arrears() external view returns (uint256);
}

contract TpmTrust {
    // P-256 group order. OpenZeppelin's verifier only accepts low-s signatures.
    uint256 private constant N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;

    // DER AlgorithmIdentifier for ecdsa-with-SHA256 and for rsaEncryption (NULL parameters).
    bytes private constant ECDSA_SHA256 = hex"300a06082a8648ce3d040302";
    bytes private constant RSA_ENCRYPTION = hex"300d06092a864886f70d0101010500";

    address public immutable admin;
    /// The registry this one follows (zero = none). Read-only use: its pledges block pledges here until paid off.
    address public immutable predecessor;

    struct Challenge {
        bytes32 ekHash;
        bytes32 nameHash;
        bytes32 commit;
        address challenger;
        bool revealed;
        bool seedRevealed;
    }

    /// Trust anchors, keyed by keccak256(x, y). Set by the admin; only ever grows.
    mapping(bytes32 => bool) public trustedRoot;
    /// sha256(EK modulus) => block timestamp at which a trusted root's signature over the certificate was verified.
    mapping(bytes32 => uint256) public ekVerifiedAt;
    Challenge[] public challenges;
    /// ekHash => RSA-2048 modulus of the bound receipt key (exponent 65537).
    mapping(bytes32 => bytes) public receiptModulus;
    /// ekHash => bond this chip is pledged to (zero = free).
    mapping(bytes32 => address) public pledgedTo;
    /// ekHash => nonce of the next batch.
    mapping(bytes32 => uint256) public nextNonce;

    event RootTrusted(bytes32 x, bytes32 y);
    event EkVerified(bytes32 indexed ekHash, bytes modulus);
    event Challenged(uint256 indexed id, bytes32 indexed ekHash, bytes32 nameHash, bytes32 commit, address challenger, bytes credential);
    event Bound(uint256 indexed id, bytes32 indexed ekHash, bytes32 nameHash, bytes secret, bytes publicArea);
    event SeedRevealed(uint256 indexed id, bytes seed);
    event Pledged(bytes32 indexed ekHash, address indexed bond);
    event BatchSettled(bytes32 indexed ekHash, address indexed bond, uint256 nonce, bytes32 root, uint256 total);

    error NotAdmin();
    error UntrustedRoot();
    error BadCert();
    error BadCertSignature();
    error UnknownEk();
    error AlreadyRevealed();
    error BadCommit();
    error NameMismatch();
    error BadPublicArea();
    error NotChallenger();
    error NotRevealed();
    error SeedAlreadyRevealed();
    error NotBound();
    error AlreadyPledged(address bond);
    error PledgedEarlier(address bond);
    error PredecessorUnreadable();
    error NotPledgedBond();
    error BadSignature();

    constructor(address admin_, address predecessor_) {
        admin = admin_;
        predecessor = predecessor_;
    }

    /// Admin-set trust anchor (flagged: whoever controls this list decides what counts as a genuine chip).
    function trustRoot(bytes32 x, bytes32 y) external {
        if (msg.sender != admin) revert NotAdmin();
        trustedRoot[keccak256(abi.encode(x, y))] = true;
        emit RootTrusted(x, y);
    }

    // ---- step 1: a genuine chip ---------------------------------------------------------------------

    function verifyEk(bytes calldata cert, bytes32 rootX, bytes32 rootY) external returns (bytes32 ekHash) {
        if (!trustedRoot[keccak256(abi.encode(rootX, rootY))]) revert UntrustedRoot();
        (bytes memory tbs, bytes32 r, bytes32 s, bytes memory modulus) = _parseCert(cert);
        uint256 su = uint256(s);
        if (su > N / 2) s = bytes32(N - su);
        if (!P256.verifySolidity(sha256(tbs), r, s, rootX, rootY)) revert BadCertSignature();
        ekHash = sha256(modulus);
        if (ekVerifiedAt[ekHash] == 0) {
            ekVerifiedAt[ekHash] = block.timestamp;
            emit EkVerified(ekHash, modulus);
        }
    }

    // ---- step 2: the same chip holds the receipt key --------------------------------------------------

    /// `nameHash` is the TPM name of the receipt key (nameAlg ‖ SHA-256(publicArea)) the credential was
    /// made for, `commit` is keccak256(secret), `credential` is the MakeCredential output the box feeds to
    /// ActivateCredential. The credential is only emitted, never stored or parsed: the box reads it from the
    /// event and an auditor recomputes it from the seed material. Anyone may challenge; the challenger's
    /// independence is what makes the result worth anything.
    function challenge(bytes32 ekHash, bytes32 nameHash, bytes32 commit, bytes calldata credential) external returns (uint256 id) {
        if (ekVerifiedAt[ekHash] == 0) revert UnknownEk();
        id = challenges.length;
        challenges.push(Challenge(ekHash, nameHash, commit, msg.sender, false, false));
        emit Challenged(id, ekHash, nameHash, commit, msg.sender, credential);
    }

    /// `publicArea` is the receipt key's TPMT_PUBLIC (without the size prefix); `secret` is what only the chip could recover.
    function reveal(uint256 id, bytes calldata secret, bytes calldata publicArea) external {
        Challenge storage c = challenges[id];
        if (c.revealed) revert AlreadyRevealed();
        address bond = pledgedTo[c.ekHash];
        if (bond != address(0)) revert AlreadyPledged(bond);
        if (keccak256(secret) != c.commit) revert BadCommit();
        if (keccak256(abi.encodePacked(bytes2(0x000b), sha256(publicArea))) != c.nameHash) revert NameMismatch();
        bytes memory modulus = _checkPublicArea(publicArea);
        c.revealed = true;
        receiptModulus[c.ekHash] = modulus;
        emit Bound(id, c.ekHash, c.nameHash, secret, publicArea);
    }

    /// Publishing the seed material (the MakeCredential seed and the OAEP randomness) lets anyone recompute the
    /// credential byte for byte and see it targeted the verified EK. The seed also decrypts the credential, so it
    /// is only accepted once the secret itself is public.
    function revealSeed(uint256 id, bytes calldata seed) external {
        Challenge storage c = challenges[id];
        if (msg.sender != c.challenger) revert NotChallenger();
        if (!c.revealed) revert NotRevealed();
        if (c.seedRevealed) revert SeedAlreadyRevealed();
        c.seedRevealed = true;
        emit SeedRevealed(id, seed);
    }

    // ---- step 3: one pledge per chip --------------------------------------------------------------------

    function pledgeMessage(bytes32 ekHash, address bond) public view returns (bytes memory) {
        return abi.encodePacked("BOXBOND-PLEDGE", address(this), block.chainid, ekHash, bond);
    }

    function pledge(bytes32 ekHash, address bond, bytes calldata signature) external {
        bytes memory modulus = receiptModulus[ekHash];
        if (modulus.length == 0) revert NotBound();
        address current = pledgedTo[ekHash];
        if (current != address(0)) revert AlreadyPledged(current);
        address earlier = _earlierLiveBond(ekHash);
        if (earlier != address(0)) revert PledgedEarlier(earlier);
        if (!RSA.pkcs1Sha256(pledgeMessage(ekHash, bond), signature, hex"010001", modulus)) revert BadSignature();
        pledgedTo[ekHash] = bond;
        emit Pledged(ekHash, bond);
    }

    /// The bond that still holds this chip, in this registry or any earlier one in the line, or zero if none does.
    /// A bond holds the chip until it reports every coupon paid and no arrears; one that cannot report counts as live.
    function liveBond(bytes32 ekHash) public view returns (address) {
        address bond = pledgedTo[ekHash];
        if (bond != address(0) && !_paidOff(bond)) return bond;
        return _earlierLiveBond(ekHash);
    }

    function _earlierLiveBond(bytes32 ekHash) private view returns (address) {
        if (predecessor == address(0)) return address(0);
        (bool ok, uint256 b) = _read(predecessor, abi.encodeWithSignature("liveBond(bytes32)", ekHash));
        if (ok) return address(uint160(b));
        // The first registry has no liveBond and no predecessor of its own: only its pledge counts.
        (ok, b) = _read(predecessor, abi.encodeWithSignature("pledgedTo(bytes32)", ekHash));
        if (!ok) revert PredecessorUnreadable();
        address bond = address(uint160(b));
        return bond != address(0) && !_paidOff(bond) ? bond : address(0);
    }

    function _paidOff(address bond) private view returns (bool) {
        (bool ok, uint256 count) = _read(bond, abi.encodeCall(IBondStatus.couponCount, ()));
        if (!ok || count == 0) return false;
        (bool ok2, uint256 done) = _read(bond, abi.encodeCall(IBondStatus.couponsDone, ()));
        if (!ok2 || done < count) return false;
        (bool ok3, uint256 owed) = _read(bond, abi.encodeCall(IBondStatus.arrears, ()));
        return ok3 && owed == 0;
    }

    /// One word from a view call; false if the target reverts, has no code or returns anything but 32 bytes.
    function _read(address target, bytes memory data) private view returns (bool ok, uint256 v) {
        bytes memory ret;
        (ok, ret) = target.staticcall(data);
        if (!ok || ret.length != 32) return (false, 0);
        v = abi.decode(ret, (uint256));
    }

    // ---- receipts ------------------------------------------------------------------------------------------

    function batchMessage(bytes32 ekHash, uint256 nonce, bytes32 root, uint256 total) public view returns (bytes memory) {
        return abi.encodePacked("BOXBOND-BATCH", address(this), block.chainid, ekHash, nonce, root, total);
    }

    /// Only the bond the chip is pledged to may consume its batches, in order, each exactly once.
    function settleBatch(bytes32 ekHash, bytes32 root, uint256 total, bytes calldata signature) external returns (uint256 nonce) {
        address bond = pledgedTo[ekHash];
        if (bond == address(0) || msg.sender != bond) revert NotPledgedBond();
        nonce = nextNonce[ekHash];
        if (!RSA.pkcs1Sha256(batchMessage(ekHash, nonce, root, total), signature, hex"010001", receiptModulus[ekHash])) {
            revert BadSignature();
        }
        nextNonce[ekHash] = nonce + 1;
        emit BatchSettled(ekHash, bond, nonce, root, total);
    }

    // ---- TPMT_PUBLIC ------------------------------------------------------------------------------------------

    /// Accepts exactly: RSA, nameAlg SHA-256, attributes fixedTPM|fixedParent|sensitiveDataOrigin|sign and neither
    /// restricted nor decrypt, any authPolicy, no symmetric, RSASSA with SHA-256, 2048 bits, default exponent.
    function _checkPublicArea(bytes calldata p) private pure returns (bytes memory modulus) {
        if (p.length < 12) revert BadPublicArea();
        if (_u16(p, 0) != 0x0001 || _u16(p, 2) != 0x000b) revert BadPublicArea();
        uint32 a = uint32(bytes4(p[4:8]));
        uint32 need = 0x2 | 0x10 | 0x20 | 0x40000;
        if (a & need != need || a & 0x10000 != 0 || a & 0x20000 != 0) revert BadPublicArea();
        uint256 o = 8 + 2 + _u16(p, 8);
        if (p.length != o + 2 + 2 + 2 + 2 + 4 + 2 + 256) revert BadPublicArea();
        if (_u16(p, o) != 0x0010) revert BadPublicArea();
        if (_u16(p, o + 2) != 0x0014) revert BadPublicArea();
        if (_u16(p, o + 4) != 0x000b) revert BadPublicArea();
        if (_u16(p, o + 6) != 2048) revert BadPublicArea();
        if (uint32(bytes4(p[o + 8:o + 12])) != 0) revert BadPublicArea();
        if (_u16(p, o + 12) != 256) revert BadPublicArea();
        modulus = p[o + 14:o + 14 + 256];
    }

    function _u16(bytes calldata b, uint256 o) private pure returns (uint16) {
        return uint16(bytes2(b[o:o + 2]));
    }

    // ---- DER --------------------------------------------------------------------------------------------------

    /// Strict parse of an X.509 certificate signed with ecdsa-with-SHA256 carrying an RSA-2048 key (exponent 65537).
    /// Every byte outside the signed part is checked, so any single-byte change is rejected.
    function _parseCert(bytes calldata cert) private pure returns (bytes memory tbs, bytes32 r, bytes32 s, bytes memory modulus) {
        bytes memory c = cert;
        if (c.length < 4 || uint8(c[0]) != 0x30) revert BadCert();
        (uint256 outerLen, uint256 i) = _len(c, 0);
        if (i + outerLen != c.length) revert BadCert();

        if (uint8(c[i]) != 0x30) revert BadCert();
        uint256 tbsEnd = _skip(c, i);
        tbs = _slice(c, i, tbsEnd - i);

        if (!_matches(c, tbsEnd, ECDSA_SHA256)) revert BadCert();
        uint256 sb = tbsEnd + ECDSA_SHA256.length;
        if (sb >= c.length || uint8(c[sb]) != 0x03) revert BadCert();
        (uint256 bl, uint256 bs) = _len(c, sb);
        if (bs + bl != c.length || uint8(c[bs]) != 0x00) revert BadCert();
        uint256 p = bs + 1;
        if (uint8(c[p]) != 0x30) revert BadCert();
        (uint256 sl, uint256 ss) = _len(c, p);
        if (ss + sl != c.length) revert BadCert();
        (r, p) = _int32(c, ss);
        (s, p) = _int32(c, p);
        if (p != c.length) revert BadCert();

        modulus = _spkiModulus(tbs);
    }

    function _spkiModulus(bytes memory t) private pure returns (bytes memory) {
        (, uint256 i) = _len(t, 0);
        if (uint8(t[i]) == 0xa0) i = _skip(t, i); // [0] version
        // serial, signature algorithm, issuer, validity, subject
        for (uint256 k; k < 5; k++) i = _skip(t, i);
        if (uint8(t[i]) != 0x30) revert BadCert();
        (, uint256 j) = _len(t, i); // inside SubjectPublicKeyInfo
        if (!_matches(t, j, RSA_ENCRYPTION)) revert BadCert();
        j += RSA_ENCRYPTION.length;
        if (uint8(t[j]) != 0x03) revert BadCert();
        (, uint256 k2) = _len(t, j);
        if (uint8(t[k2]) != 0x00) revert BadCert();
        k2++;
        if (uint8(t[k2]) != 0x30) revert BadCert();
        (, uint256 m) = _len(t, k2);
        if (uint8(t[m]) != 0x02) revert BadCert();
        (uint256 nl, uint256 ns) = _len(t, m);
        if (nl != 257 || uint8(t[ns]) != 0x00 || uint8(t[ns + 1]) & 0x80 == 0) revert BadCert();
        if (!_matches(t, ns + nl, hex"0203010001")) revert BadCert();
        return _slice(t, ns + 1, 256);
    }

    /// Reads one DER INTEGER as an unsigned value of at most 32 bytes, rejecting negative and non-minimal encodings.
    function _int32(bytes memory b, uint256 i) private pure returns (bytes32 v, uint256 next) {
        if (uint8(b[i]) != 0x02) revert BadCert();
        (uint256 l, uint256 st) = _len(b, i);
        if (l == 0 || uint8(b[st]) & 0x80 != 0) revert BadCert();
        if (l > 1 && uint8(b[st]) == 0 && uint8(b[st + 1]) & 0x80 == 0) revert BadCert();
        if (uint8(b[st]) == 0) {
            st++;
            l--;
        }
        if (l > 32) revert BadCert();
        uint256 x;
        for (uint256 k; k < l; k++) x = (x << 8) | uint8(b[st + k]);
        return (bytes32(x), st + l);
    }

    /// Length of the DER element at `i` and the offset of its content. Rejects indefinite and non-minimal lengths
    /// and anything that runs past the buffer.
    function _len(bytes memory b, uint256 i) private pure returns (uint256 l, uint256 start) {
        uint8 f = uint8(b[i + 1]);
        if (f < 0x80) {
            l = f;
            start = i + 2;
        } else {
            uint8 n = f & 0x7f;
            if (n == 0 || n > 2) revert BadCert();
            for (uint256 k; k < n; k++) l = (l << 8) | uint8(b[i + 2 + k]);
            if (l < (n == 1 ? 0x80 : 0x100)) revert BadCert();
            start = i + 2 + n;
        }
        if (start + l > b.length) revert BadCert();
    }

    function _skip(bytes memory b, uint256 i) private pure returns (uint256) {
        (uint256 l, uint256 s) = _len(b, i);
        return s + l;
    }

    function _matches(bytes memory b, uint256 at, bytes memory want) private pure returns (bool) {
        if (at + want.length > b.length) return false;
        for (uint256 k; k < want.length; k++) {
            if (b[at + k] != want[k]) return false;
        }
        return true;
    }

    function _slice(bytes memory b, uint256 from, uint256 len) private pure returns (bytes memory out) {
        out = new bytes(len);
        for (uint256 k; k < len; k++) out[k] = b[from + k];
    }
}
