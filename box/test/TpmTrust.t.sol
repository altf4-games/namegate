// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TpmTrust} from "../contracts/TpmTrust.sol";
import {MockBondStatus, MockFirstTrust, Mute, PartialBond} from "./doubles/Doubles.sol";

/// Every positive case runs on real data from the Dell OptiPlex's Nuvoton TPM: its EK certificate,
/// the public area of a non-exportable receipt key that chip created, a secret the chip recovered
/// through TPM2_ActivateCredential, and signatures the chip produced over the exact messages the
/// contract builds (box/tools/vectors.py, box/tools/tpm-sign.sh).
contract TpmTrustTest is Test {
    TpmTrust trust;
    address constant TRUST = 0x5000000000000000000000000000000000000001;
    address constant BOND = 0x7000000000000000000000000000000000000002;
    address constant ADMIN = address(0xA11CE);
    address constant CHALLENGER = address(0xC0FFEE);

    // Nuvoton TPM Root CA 2110 public key (P-256), from the root certificate in the EK certificate's AIA field.
    bytes32 constant ROOT_X = 0xfbfdb8ad81366f3f9e623236c736fda287574591a6dce07b78ca008814328b10;
    bytes32 constant ROOT_Y = 0x228925e0b1378a8a57583dc7aeec637fdbe42cc0c9ad378ade15a1db2492e324;

    /// Stand-in bytes for the credential blob; the contract only publishes them, it never parses them.
    bytes constant CREDENTIAL = hex"badcc0de00000001";

    bytes ek;
    bytes pub;
    bytes secret;
    bytes pledgeSig;
    bytes batch0Sig;
    bytes batch1Sig;
    bytes32 ekHash;
    bytes32 keyName;
    bytes32[2] roots;
    uint256[2] totals;

    function setUp() public {
        vm.chainId(296);
        deployCodeTo("TpmTrust.sol:TpmTrust", abi.encode(ADMIN, address(0)), TRUST);
        trust = TpmTrust(TRUST);
        vm.prank(ADMIN);
        trust.trustRoot(ROOT_X, ROOT_Y);

        ek = _hex("ek.hex");
        pub = _hex("pub.hex");
        secret = _hex("secret.hex");
        pledgeSig = _hex("pledge.sig.hex");
        batch0Sig = _hex("batch0.sig.hex");
        batch1Sig = _hex("batch1.sig.hex");
        keyName = _nameHash(pub);

        string memory ids = vm.readFile("box/test/data/ids.json");
        ekHash = vm.parseJsonBytes32(ids, ".ekHash");
        bytes32[] memory r = abi.decode(vm.parseJson(ids, ".roots"), (bytes32[]));
        roots = [r[0], r[1]];
        uint256[] memory t = abi.decode(vm.parseJson(ids, ".totals"), (uint256[]));
        totals = [t[0], t[1]];
    }

    // ---- helpers --------------------------------------------------------------------------------

    function _hex(string memory file) internal view returns (bytes memory) {
        return vm.parseBytes(string.concat("0x", vm.readFile(string.concat("box/test/data/", file))));
    }

    function _nameHash(bytes memory publicArea) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(bytes2(0x000b), sha256(publicArea)));
    }

    function _verified() internal returns (bytes32) {
        return trust.verifyEk(ek, ROOT_X, ROOT_Y);
    }

    function _bound() internal returns (uint256 id) {
        _verified();
        vm.prank(CHALLENGER);
        id = trust.challenge(ekHash, keyName, keccak256(secret), CREDENTIAL);
        trust.reveal(id, secret, pub);
    }

    function _pledged() internal {
        _bound();
        trust.pledge(ekHash, BOND, pledgeSig);
    }

    // ---- the whole chain on real data -------------------------------------------------------------

    function test_realChipFromCertificateToSettledBatch() public {
        assertEq(_verified(), ekHash, "EK hash is the hash of the certificate's RSA modulus");
        assertGt(trust.ekVerifiedAt(ekHash), 0);

        vm.prank(CHALLENGER);
        uint256 id = trust.challenge(ekHash, keyName, keccak256(secret), CREDENTIAL);
        trust.reveal(id, secret, pub);
        assertEq(trust.receiptModulus(ekHash).length, 256);

        trust.pledge(ekHash, BOND, pledgeSig);
        assertEq(trust.pledgedTo(ekHash), BOND);

        vm.prank(BOND);
        assertEq(trust.settleBatch(ekHash, roots[0], totals[0], batch0Sig), 0);
        vm.prank(BOND);
        assertEq(trust.settleBatch(ekHash, roots[1], totals[1], batch1Sig), 1);
        assertEq(trust.nextNonce(ekHash), 2);
    }

    // ---- step 1: the certificate ----------------------------------------------------------------

    function test_everySingleByteChangeToTheCertificateIsRejected() public {
        for (uint256 i = 0; i < ek.length; i++) {
            bytes memory bad = ek;
            bad[i] = bytes1(uint8(bad[i]) ^ 0x01);
            try trust.verifyEk(bad, ROOT_X, ROOT_Y) returns (bytes32) {
                revert(string.concat("accepted a certificate changed at byte ", vm.toString(i)));
            } catch {}
        }
    }

    function test_trailingBytesAfterTheCertificateAreRejected() public {
        vm.expectRevert(TpmTrust.BadCert.selector);
        trust.verifyEk(bytes.concat(ek, hex"00"), ROOT_X, ROOT_Y);
    }

    function test_truncatedCertificateIsRejected() public {
        bytes memory cut = new bytes(ek.length - 1);
        for (uint256 i = 0; i < cut.length; i++) cut[i] = ek[i];
        vm.expectRevert();
        trust.verifyEk(cut, ROOT_X, ROOT_Y);
    }

    function testFuzz_arbitraryBytesAreNeverAcceptedAsACertificate(bytes calldata junk) public {
        vm.expectRevert();
        trust.verifyEk(junk, ROOT_X, ROOT_Y);
    }

    function testFuzz_aCertificateSignedByAnUntrustedKeyIsRejected(bytes32 qx, bytes32 qy) public {
        vm.assume(qx != ROOT_X || qy != ROOT_Y);
        vm.expectRevert(TpmTrust.UntrustedRoot.selector);
        trust.verifyEk(ek, qx, qy);
    }

    function test_aTrustedRootThatDidNotSignTheCertificateIsRejected() public {
        // The generator point of P-256 is a valid curve point nobody signed with.
        bytes32 gx = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296;
        bytes32 gy = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5;
        vm.prank(ADMIN);
        trust.trustRoot(gx, gy);
        vm.expectRevert(TpmTrust.BadCertSignature.selector);
        trust.verifyEk(ek, gx, gy);
    }

    function test_onlyTheAdminCanTrustARoot() public {
        vm.expectRevert(TpmTrust.NotAdmin.selector);
        trust.trustRoot(bytes32(uint256(1)), bytes32(uint256(2)));
    }

    // ---- step 2: commit and reveal ----------------------------------------------------------------

    /// The credential travels on chain: the box reads it from this event, and an auditor can recompute it from the seed.
    function test_theChallengeEventCarriesTheCredential() public {
        _verified();
        vm.expectEmit(true, true, false, true);
        emit TpmTrust.Challenged(0, ekHash, keyName, keccak256(secret), CHALLENGER, CREDENTIAL);
        vm.prank(CHALLENGER);
        trust.challenge(ekHash, keyName, keccak256(secret), CREDENTIAL);
    }

    /// Both are public in the reveal calldata anyway; the event makes the audit possible from logs alone.
    function test_theBoundEventCarriesTheRevealedSecretAndTheKeysPublicArea() public {
        _verified();
        vm.prank(CHALLENGER);
        uint256 id = trust.challenge(ekHash, keyName, keccak256(secret), CREDENTIAL);
        vm.expectEmit(true, true, false, true);
        emit TpmTrust.Bound(id, ekHash, keyName, secret, pub);
        trust.reveal(id, secret, pub);
    }

    function test_challengeNeedsAVerifiedChip() public {
        vm.expectRevert(TpmTrust.UnknownEk.selector);
        trust.challenge(ekHash, keyName, keccak256(secret), CREDENTIAL);
    }

    function test_aWrongSecretIsRejected() public {
        _verified();
        uint256 id = trust.challenge(ekHash, keyName, keccak256(secret), CREDENTIAL);
        bytes memory wrong = secret;
        wrong[0] = bytes1(uint8(wrong[0]) ^ 0x01);
        vm.expectRevert(TpmTrust.BadCommit.selector);
        trust.reveal(id, wrong, pub);
    }

    function test_aPublicAreaThatDoesNotMatchTheChallengedNameIsRejected() public {
        _verified();
        uint256 id = trust.challenge(ekHash, keccak256("some other key"), keccak256(secret), CREDENTIAL);
        vm.expectRevert(TpmTrust.NameMismatch.selector);
        trust.reveal(id, secret, pub);
    }

    function test_aChallengeCanOnlyBeRevealedOnce() public {
        uint256 id = _bound();
        vm.expectRevert(TpmTrust.AlreadyRevealed.selector);
        trust.reveal(id, secret, pub);
    }

    /// Each row clears or sets one flag, or changes one field, of the receipt key's public area. The
    /// challenge uses the changed key's own name, so the only thing that can reject it is the policy.
    function test_keysThatAreNotNonExportableSigningKeysAreRejected() public {
        uint256[10] memory offsets = [uint256(7), 7, 7, 5, 5, 13, 15, 17, 21, 3];
        uint8[10] memory flips = [uint8(0x02), 0x10, 0x20, 0x04, 0x01, 0x01, 0x01, 0x01, 0x01, 0x01];
        // fixedTPM off, fixedParent off, sensitiveDataOrigin off, sign off, restricted on, scheme, scheme hash,
        // key size, exponent, name algorithm
        for (uint256 i = 0; i < offsets.length; i++) {
            bytes memory p = pub;
            p[offsets[i]] = bytes1(uint8(p[offsets[i]]) ^ flips[i]);
            _verifiedOnce();
            uint256 id = trust.challenge(ekHash, _nameHash(p), keccak256(secret), CREDENTIAL);
            vm.expectRevert(TpmTrust.BadPublicArea.selector);
            trust.reveal(id, secret, p);
        }
    }

    function test_aDecryptKeyIsRejected() public {
        bytes memory p = pub;
        p[5] = bytes1(uint8(p[5]) | 0x02);
        _verifiedOnce();
        uint256 id = trust.challenge(ekHash, _nameHash(p), keccak256(secret), CREDENTIAL);
        vm.expectRevert(TpmTrust.BadPublicArea.selector);
        trust.reveal(id, secret, p);
    }

    function test_aTruncatedPublicAreaIsRejected() public {
        bytes memory p = new bytes(pub.length - 1);
        for (uint256 i = 0; i < p.length; i++) p[i] = pub[i];
        _verifiedOnce();
        uint256 id = trust.challenge(ekHash, _nameHash(p), keccak256(secret), CREDENTIAL);
        vm.expectRevert();
        trust.reveal(id, secret, p);
    }

    function test_theSeedCanOnlyBeRevealedByTheChallenger() public {
        uint256 id = _bound();
        vm.expectRevert(TpmTrust.NotChallenger.selector);
        trust.revealSeed(id, hex"01");
        vm.expectEmit(true, false, false, true);
        emit TpmTrust.SeedRevealed(id, hex"0102");
        vm.prank(CHALLENGER);
        trust.revealSeed(id, hex"0102");
        vm.prank(CHALLENGER);
        vm.expectRevert(TpmTrust.SeedAlreadyRevealed.selector);
        trust.revealSeed(id, hex"0102");
    }

    /// The seed decrypts the credential, so publishing it before the secret is revealed would leak the secret.
    function test_theSeedIsRefusedBeforeTheSecretIsRevealed() public {
        _verified();
        vm.prank(CHALLENGER);
        uint256 id = trust.challenge(ekHash, keyName, keccak256(secret), CREDENTIAL);
        vm.prank(CHALLENGER);
        vm.expectRevert(TpmTrust.NotRevealed.selector);
        trust.revealSeed(id, hex"0102");
    }

    function _verifiedOnce() internal {
        if (trust.ekVerifiedAt(ekHash) == 0) _verified();
    }

    // ---- step 4: one pledge per chip, signed by the chip -------------------------------------------

    function test_pledgeNeedsABoundReceiptKey() public {
        _verified();
        vm.expectRevert(TpmTrust.NotBound.selector);
        trust.pledge(ekHash, BOND, pledgeSig);
    }

    function test_aPledgeNotSignedByTheChipIsRejected() public {
        _bound();
        bytes memory bad = pledgeSig;
        bad[10] = bytes1(uint8(bad[10]) ^ 0x01);
        vm.expectRevert(TpmTrust.BadSignature.selector);
        trust.pledge(ekHash, BOND, bad);
    }

    function test_aPledgeSignedForAnotherBondIsRejected() public {
        _bound();
        vm.expectRevert(TpmTrust.BadSignature.selector);
        trust.pledge(ekHash, address(0xBEEF), pledgeSig);
    }

    function test_aSecondPledgeOfTheSameChipReverts() public {
        _pledged();
        vm.expectRevert(abi.encodeWithSelector(TpmTrust.AlreadyPledged.selector, BOND));
        trust.pledge(ekHash, BOND, pledgeSig);
    }

    function test_aPledgedChipCannotBeRebound() public {
        _pledged();
        vm.prank(CHALLENGER);
        uint256 id = trust.challenge(ekHash, keyName, keccak256(secret), CREDENTIAL);
        vm.expectRevert(abi.encodeWithSelector(TpmTrust.AlreadyPledged.selector, BOND));
        trust.reveal(id, secret, pub);
    }

    // ---- what the contract cannot check: the challenger ---------------------------------------------------------
    //
    // The credential is only published, never parsed, so the contract cannot tell a real MakeCredential from random
    // bytes. Whoever challenges decides which key is bound, and the last reveal before the pledge wins. These two tests
    // pin that down as a recorded limit (the README says it too): the binding is only as good as the challenger's
    // independence, and the seed audit exposes a fake challenge but does not undo it.

    function _otherKeyPublicArea() internal view returns (bytes memory p) {
        p = pub;
        p[p.length - 1] = bytes1(uint8(p[p.length - 1]) ^ 0x01); // same attributes, a different modulus
    }

    function test_aStrangerCanBindAnyKeyToAVerifiedChipWithAMadeUpCredential() public {
        _verified();
        bytes memory other = _otherKeyPublicArea();
        bytes memory madeUpSecret = hex"11223344556677889900aabbccddeeff00112233445566778899aabbccddeeff";
        address stranger = address(0xBAD);
        vm.prank(stranger);
        uint256 id = trust.challenge(ekHash, _nameHash(other), keccak256(madeUpSecret), hex"deadbeef");
        trust.reveal(id, madeUpSecret, other);
        assertFalse(keccak256(trust.receiptModulus(ekHash)) == keccak256(_modulusOf(pub)), "the stranger's key is now the bound key");
    }

    function test_aLaterRevealReplacesTheBoundKeyUntilTheChipIsPledged() public {
        _bound();
        bytes32 honest = keccak256(trust.receiptModulus(ekHash));
        bytes memory other = _otherKeyPublicArea();
        bytes memory madeUpSecret = hex"aa";
        uint256 id = trust.challenge(ekHash, _nameHash(other), keccak256(madeUpSecret), hex"");
        trust.reveal(id, madeUpSecret, other);
        assertTrue(keccak256(trust.receiptModulus(ekHash)) != honest, "replaced before any pledge");
    }

    function _modulusOf(bytes memory publicArea) internal pure returns (bytes memory m) {
        m = new bytes(256);
        for (uint256 i; i < 256; i++) m[i] = publicArea[publicArea.length - 256 + i];
    }

    // ---- moving a chip to a new registry only after its bond is paid off ---------------------------------
    //
    // The pledge signature covers the registry's own address, so the real chip's fixture signature only fits the
    // registry at TRUST. These tests put a registry with a predecessor at that address and stand in for the
    // earlier registry and its bond with doubles.

    function _successorOf(address pred) internal {
        deployCodeTo("TpmTrust.sol:TpmTrust", abi.encode(ADMIN, pred), TRUST);
        vm.prank(ADMIN);
        trust.trustRoot(ROOT_X, ROOT_Y);
    }

    function _firstTrustHolding(address bond) internal returns (MockFirstTrust first) {
        first = new MockFirstTrust();
        first.setPledge(ekHash, bond);
    }

    function test_aChipWhoseEarlierBondIsPaidOffCanBePledgedInTheNextRegistry() public {
        MockBondStatus old = new MockBondStatus(4, 4, 0);
        _successorOf(address(_firstTrustHolding(address(old))));
        assertEq(trust.liveBond(ekHash), address(0));
        _pledged();
        assertEq(trust.pledgedTo(ekHash), BOND);
    }

    function test_aChipWhoseEarlierBondHasCouponsLeftCannotBePledged() public {
        MockBondStatus old = new MockBondStatus(3, 4, 0);
        _successorOf(address(_firstTrustHolding(address(old))));
        assertEq(trust.liveBond(ekHash), address(old));
        _bound();
        vm.expectRevert(abi.encodeWithSelector(TpmTrust.PledgedEarlier.selector, address(old)));
        trust.pledge(ekHash, BOND, pledgeSig);
    }

    function test_aChipWhoseEarlierBondStillOwesArrearsCannotBePledged() public {
        MockBondStatus old = new MockBondStatus(4, 4, 1);
        _successorOf(address(_firstTrustHolding(address(old))));
        _bound();
        vm.expectRevert(abi.encodeWithSelector(TpmTrust.PledgedEarlier.selector, address(old)));
        trust.pledge(ekHash, BOND, pledgeSig);
    }

    function test_anEarlierBondThatCannotReportItsStateCountsAsLive() public {
        address mute = address(new Mute());
        _successorOf(address(_firstTrustHolding(mute)));
        assertEq(trust.liveBond(ekHash), mute);
        _bound();
        vm.expectRevert(abi.encodeWithSelector(TpmTrust.PledgedEarlier.selector, mute));
        trust.pledge(ekHash, BOND, pledgeSig);
    }

    function test_aBondWithNoCouponsIsNotPaidOff() public {
        MockBondStatus old = new MockBondStatus(0, 0, 0);
        _successorOf(address(_firstTrustHolding(address(old))));
        assertEq(trust.liveBond(ekHash), address(old));
    }

    function test_aChipTheEarlierRegistryNeverHeldIsFree() public {
        _successorOf(address(new MockFirstTrust()));
        assertEq(trust.liveBond(ekHash), address(0));
        _pledged();
    }

    function test_withNoPredecessorOnlyThisRegistryCounts() public {
        assertEq(trust.predecessor(), address(0));
        assertEq(trust.liveBond(ekHash), address(0));
        _pledged();
        assertEq(trust.liveBond(ekHash), BOND, "a bond that reports nothing counts as live");
    }

    function test_theCheckFollowsTheWholeLineOfRegistries() public {
        // first registry (old style) holds the chip for a live bond; the middle registry never held it.
        MockBondStatus live = new MockBondStatus(1, 4, 0);
        MockFirstTrust first = _firstTrustHolding(address(live));
        TpmTrust middle = new TpmTrust(ADMIN, address(first));
        assertEq(middle.liveBond(ekHash), address(live), "the middle registry sees the first one's live bond");
        _successorOf(address(middle));
        assertEq(trust.liveBond(ekHash), address(live), "and so does the newest");
        _bound();
        vm.expectRevert(abi.encodeWithSelector(TpmTrust.PledgedEarlier.selector, address(live)));
        trust.pledge(ekHash, BOND, pledgeSig);

        live.set(4, 4, 0);
        assertEq(trust.liveBond(ekHash), address(0));
        trust.pledge(ekHash, BOND, pledgeSig);
    }

    function _payOff(address bond) internal {
        MockBondStatus paid = new MockBondStatus(4, 4, 0);
        vm.etch(bond, address(paid).code);
        vm.store(bond, bytes32(uint256(0)), bytes32(uint256(4)));
        vm.store(bond, bytes32(uint256(1)), bytes32(uint256(4)));
    }

    function test_aNewerRegistrySeesTheRealChipPledgedHereUntilItsBondIsPaidOff() public {
        _pledged();
        TpmTrust next = new TpmTrust(ADMIN, TRUST);
        assertEq(next.liveBond(ekHash), BOND);
        _payOff(BOND);
        assertEq(next.liveBond(ekHash), address(0));
    }

    function test_aPredecessorThatAnswersNeitherQuestionBlocksEveryPledge() public {
        _successorOf(address(new Mute()));
        vm.expectRevert(TpmTrust.PredecessorUnreadable.selector);
        trust.liveBond(ekHash);
        _bound();
        vm.expectRevert(TpmTrust.PredecessorUnreadable.selector);
        trust.pledge(ekHash, BOND, pledgeSig);
    }

    function test_aBondThatReturnsTheWrongShapeCountsAsLive() public {
        // A first-style registry is itself not a bond: asked for couponCount it reverts, so it reads as live.
        MockFirstTrust notABond = new MockFirstTrust();
        _successorOf(address(_firstTrustHolding(address(notABond))));
        assertEq(trust.liveBond(ekHash), address(notABond));
    }

    function _holdsLiveOrNot(address bond) internal returns (address) {
        _successorOf(address(_firstTrustHolding(bond)));
        return trust.liveBond(ekHash);
    }

    function test_aBondThatAnswersAllThreeQuestionsCorrectlyIsPaidOff() public {
        address b = address(new PartialBond(true, true, true, false));
        assertEq(_holdsLiveOrNot(b), address(0), "control for the partial-bond cases below");
    }

    function test_aBondThatCannotReportItsArrearsCountsAsLive() public {
        address b = address(new PartialBond(true, true, false, false));
        assertEq(_holdsLiveOrNot(b), b);
    }

    function test_aBondThatCannotReportCouponsDoneCountsAsLive() public {
        address b = address(new PartialBond(true, false, true, false));
        assertEq(_holdsLiveOrNot(b), b);
    }

    function test_aBondThatCannotReportItsCouponCountCountsAsLive() public {
        address b = address(new PartialBond(false, true, true, false));
        assertEq(_holdsLiveOrNot(b), b);
    }

    function test_aBondThatAnswersWithMoreThanOneWordCountsAsLive() public {
        address b = address(new PartialBond(true, true, true, true));
        assertEq(_holdsLiveOrNot(b), b);
    }

    function test_aBondAddressWithNoCodeCountsAsLive() public {
        address b = address(0xDEADBEEF);
        assertEq(_holdsLiveOrNot(b), b);
    }

    function test_aPledgeInThisRegistryStillBlocksASecondOneAfterItsBondIsPaidOff() public {
        _pledged();
        _payOff(BOND);
        assertEq(trust.liveBond(ekHash), address(0));
        vm.expectRevert(abi.encodeWithSelector(TpmTrust.AlreadyPledged.selector, BOND));
        trust.pledge(ekHash, BOND, pledgeSig);
    }

    // ---- receipts ---------------------------------------------------------------------------------

    function test_onlyThePledgedBondCanSettleABatch() public {
        _pledged();
        vm.expectRevert(TpmTrust.NotPledgedBond.selector);
        trust.settleBatch(ekHash, roots[0], totals[0], batch0Sig);
    }

    function test_aBatchSignatureThatWasChangedIsRejected() public {
        _pledged();
        bytes memory bad = batch0Sig;
        bad[10] = bytes1(uint8(bad[10]) ^ 0x01);
        vm.prank(BOND);
        vm.expectRevert(TpmTrust.BadSignature.selector);
        trust.settleBatch(ekHash, roots[0], totals[0], bad);
    }

    function test_aBatchWithAnotherRootIsRejected() public {
        _pledged();
        vm.prank(BOND);
        vm.expectRevert(TpmTrust.BadSignature.selector);
        trust.settleBatch(ekHash, keccak256("another root"), totals[0], batch0Sig);
    }

    function test_aBatchWithAnotherTotalIsRejected() public {
        _pledged();
        vm.prank(BOND);
        vm.expectRevert(TpmTrust.BadSignature.selector);
        trust.settleBatch(ekHash, roots[0], totals[0] + 1, batch0Sig);
    }

    function test_aSettledBatchCannotBeReplayed() public {
        _pledged();
        vm.startPrank(BOND);
        trust.settleBatch(ekHash, roots[0], totals[0], batch0Sig);
        vm.expectRevert(TpmTrust.BadSignature.selector);
        trust.settleBatch(ekHash, roots[0], totals[0], batch0Sig);
        vm.stopPrank();
    }

    function test_batchesMustBeSettledInOrder() public {
        _pledged();
        vm.prank(BOND);
        vm.expectRevert(TpmTrust.BadSignature.selector);
        trust.settleBatch(ekHash, roots[1], totals[1], batch1Sig);
    }

    // ---- certificate encodings the real certificate cannot exercise ---------------------------------------
    //
    // The EK certificate is signed by Nuvoton, so none of its bytes can be re-encoded and still verify.
    // These tests use synthetic certificates signed by a test-only P-256 root (never a claim about the real
    // chip). The control test proves the builder produces something the contract accepts.

    uint256 constant TEST_ROOT_KEY = 0xC0FFEE15BADC0DE5EED5EED5EED5EED5EED5EED5EED5EED5EED5EED5EED5EED5 % 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;
    bytes constant ECDSA_SHA256_ALG = hex"300a06082a8648ce3d040302";
    bytes constant RSA_ENCRYPTION_ALG = hex"300d06092a864886f70d0101010500";

    function _der(bytes1 tag, bytes memory content) internal pure returns (bytes memory) {
        if (content.length < 0x80) return abi.encodePacked(tag, uint8(content.length), content);
        if (content.length < 0x100) return abi.encodePacked(tag, uint8(0x81), uint8(content.length), content);
        return abi.encodePacked(tag, uint8(0x82), uint16(content.length), content);
    }

    /// Encodes a length in long form even when short form would do (not minimal DER).
    function _derLongForm(bytes1 tag, bytes memory content) internal pure returns (bytes memory) {
        return abi.encodePacked(tag, uint8(0x81), uint8(content.length), content);
    }

    function _syntheticModulus() internal pure returns (bytes memory m) {
        m = abi.encodePacked(sha256("test modulus 1"), sha256("test modulus 2"), sha256("test modulus 3"), sha256("test modulus 4"),
            sha256("test modulus 5"), sha256("test modulus 6"), sha256("test modulus 7"), sha256("test modulus 8"));
        m[0] = bytes1(uint8(m[0]) | 0x80);
    }

    function _syntheticTbs(uint32 serial, bytes memory modulusInt, bytes memory exponentInt) internal pure returns (bytes memory) {
        bytes memory spki = _der(0x30, abi.encodePacked(RSA_ENCRYPTION_ALG, _der(0x03, abi.encodePacked(bytes1(0x00), _der(0x30, abi.encodePacked(modulusInt, exponentInt))))));
        return _der(0x30, abi.encodePacked(hex"a003020102", _der(0x02, abi.encodePacked(serial)), ECDSA_SHA256_ALG, _der(0x30, ""), _der(0x30, ""), _der(0x30, ""), spki));
    }

    function _minimalInt(bytes32 v) internal pure returns (bytes memory) {
        uint256 i;
        while (i < 31 && v[i] == 0) i++;
        bytes memory raw = new bytes(32 - i);
        for (uint256 k; k < raw.length; k++) raw[k] = v[i + k];
        if (uint8(raw[0]) & 0x80 != 0) raw = abi.encodePacked(bytes1(0x00), raw);
        return _der(0x02, raw);
    }

    function _assemble(bytes memory tbs, bytes memory sigSeq) internal pure returns (bytes memory) {
        return _der(0x30, abi.encodePacked(tbs, ECDSA_SHA256_ALG, _der(0x03, abi.encodePacked(bytes1(0x00), sigSeq))));
    }

    function _signTbs(bytes memory tbs) internal pure returns (bytes32 r, bytes32 s) {
        return vm.signP256(TEST_ROOT_KEY, sha256(tbs));
    }

    function _syntheticRoot() internal returns (bytes32 x, bytes32 y) {
        (uint256 qx, uint256 qy) = vm.publicKeyP256(TEST_ROOT_KEY);
        (x, y) = (bytes32(qx), bytes32(qy));
        vm.prank(ADMIN);
        trust.trustRoot(x, y);
    }

    function _paddedModulusInt() internal pure returns (bytes memory) {
        return _der(0x02, abi.encodePacked(bytes1(0x00), _syntheticModulus()));
    }

    function _exp65537() internal pure returns (bytes memory) {
        return hex"0203010001";
    }

    function test_aSyntheticCertificateSignedByAnAcceptedRootIsAccepted() public {
        (bytes32 x, bytes32 y) = _syntheticRoot();
        bytes memory tbs = _syntheticTbs(1, _paddedModulusInt(), _exp65537());
        (bytes32 r, bytes32 s) = _signTbs(tbs);
        bytes memory cert = _assemble(tbs, _der(0x30, abi.encodePacked(_minimalInt(r), _minimalInt(s))));
        assertEq(trust.verifyEk(cert, x, y), sha256(_syntheticModulus()));
    }

    function test_anExponentOtherThan65537IsRejected() public {
        (bytes32 x, bytes32 y) = _syntheticRoot();
        bytes memory tbs = _syntheticTbs(1, _paddedModulusInt(), hex"020103");
        (bytes32 r, bytes32 s) = _signTbs(tbs);
        bytes memory cert = _assemble(tbs, _der(0x30, abi.encodePacked(_minimalInt(r), _minimalInt(s))));
        vm.expectRevert(TpmTrust.BadCert.selector);
        trust.verifyEk(cert, x, y);
    }

    function test_aModulusThatIsNot2048BitsIsRejected() public {
        (bytes32 x, bytes32 y) = _syntheticRoot();
        bytes memory m = _syntheticModulus();
        bytes memory short = new bytes(255);
        for (uint256 i; i < 255; i++) short[i] = m[i];
        bytes[2] memory bad = [_der(0x02, abi.encodePacked(bytes1(0x00), short)), _der(0x02, abi.encodePacked(bytes1(0x00), m, hex"01"))];
        for (uint256 k; k < bad.length; k++) {
            bytes memory tbs = _syntheticTbs(1, bad[k], _exp65537());
            (bytes32 r, bytes32 s) = _signTbs(tbs);
            bytes memory cert = _assemble(tbs, _der(0x30, abi.encodePacked(_minimalInt(r), _minimalInt(s))));
            vm.expectRevert(TpmTrust.BadCert.selector);
            trust.verifyEk(cert, x, y);
        }
    }

    function test_aNegativeSignatureIntegerIsRejected() public {
        (bytes32 x, bytes32 y) = _syntheticRoot();
        // Find a certificate whose r has its top bit set, so the canonical encoding carries a 0x00 pad,
        // then drop the pad: the same bytes now read as a negative INTEGER.
        for (uint32 serial = 1; serial < 64; serial++) {
            bytes memory tbs = _syntheticTbs(serial, _paddedModulusInt(), _exp65537());
            (bytes32 r, bytes32 s) = _signTbs(tbs);
            if (uint8(r[0]) & 0x80 == 0) continue;
            bytes memory negativeR = _der(0x02, abi.encodePacked(r));
            bytes memory cert = _assemble(tbs, _der(0x30, abi.encodePacked(negativeR, _minimalInt(s))));
            vm.expectRevert(TpmTrust.BadCert.selector);
            trust.verifyEk(cert, x, y);
            // control: the canonical encoding of the same signature is accepted
            bytes memory canonical = _assemble(tbs, _der(0x30, abi.encodePacked(_minimalInt(r), _minimalInt(s))));
            trust.verifyEk(canonical, x, y);
            return;
        }
        revert("no certificate with a high r found");
    }

    function test_aSignatureIntegerWithARedundantLeadingZeroIsRejected() public {
        (bytes32 x, bytes32 y) = _syntheticRoot();
        bytes memory tbs = _syntheticTbs(1, _paddedModulusInt(), _exp65537());
        (bytes32 r, bytes32 s) = _signTbs(tbs);
        bytes memory rInt = _minimalInt(r);
        bytes memory raw = new bytes(rInt.length - 2);
        for (uint256 i; i < raw.length; i++) raw[i] = rInt[i + 2];
        bytes memory redundant = _der(0x02, abi.encodePacked(bytes1(0x00), raw));
        bytes memory cert = _assemble(tbs, _der(0x30, abi.encodePacked(redundant, _minimalInt(s))));
        vm.expectRevert(TpmTrust.BadCert.selector);
        trust.verifyEk(cert, x, y);
    }

    function test_bytesInsideTheSignatureSequenceAfterSAreRejected() public {
        (bytes32 x, bytes32 y) = _syntheticRoot();
        bytes memory tbs = _syntheticTbs(1, _paddedModulusInt(), _exp65537());
        (bytes32 r, bytes32 s) = _signTbs(tbs);
        bytes memory cert = _assemble(tbs, _der(0x30, abi.encodePacked(_minimalInt(r), _minimalInt(s), hex"00")));
        vm.expectRevert(TpmTrust.BadCert.selector);
        trust.verifyEk(cert, x, y);
    }

    function test_aLengthEncodedInLongFormWhenShortWouldDoIsRejected() public {
        (bytes32 x, bytes32 y) = _syntheticRoot();
        bytes memory tbs = _syntheticTbs(1, _paddedModulusInt(), _exp65537());
        (bytes32 r, bytes32 s) = _signTbs(tbs);
        bytes memory cert = _assemble(tbs, _derLongForm(0x30, abi.encodePacked(_minimalInt(r), _minimalInt(s))));
        vm.expectRevert(TpmTrust.BadCert.selector);
        trust.verifyEk(cert, x, y);
    }

    function test_aKeyThatIsNotRsaEncryptionIsRejectedEvenWithTheSameLengthAlgorithmIdentifier() public {
        (bytes32 x, bytes32 y) = _syntheticRoot();
        // sha256WithRSAEncryption (…0101 0b) has the same DER length as rsaEncryption (…0101 01).
        bytes memory otherAlg = hex"300d06092a864886f70d01010b0500";
        bytes memory spki = _der(0x30, abi.encodePacked(otherAlg, _der(0x03, abi.encodePacked(bytes1(0x00), _der(0x30, abi.encodePacked(_paddedModulusInt(), _exp65537()))))));
        bytes memory tbs = _der(0x30, abi.encodePacked(hex"a003020102", _der(0x02, abi.encodePacked(uint32(1))), ECDSA_SHA256_ALG, _der(0x30, ""), _der(0x30, ""), _der(0x30, ""), spki));
        (bytes32 r, bytes32 s) = _signTbs(tbs);
        bytes memory cert = _assemble(tbs, _der(0x30, abi.encodePacked(_minimalInt(r), _minimalInt(s))));
        vm.expectRevert(TpmTrust.BadCert.selector);
        trust.verifyEk(cert, x, y);
    }
}
