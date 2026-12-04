// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {CCIPReceiver} from "@chainlink/contracts-ccip/contracts/applications/CCIPReceiver.sol";
import {Client} from "@chainlink/contracts-ccip/contracts/libraries/Client.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IMandateSource} from "./IMandateSource.sol";

/**
 * @title MandateMirror
 * @notice Receives agent mandates from `MandateBeacon` on Sepolia over Chainlink CCIP and answers
 *         `mandateOf(agent)` for the auction's validation hook. A separate pair from NameGate's compliance
 *         beacon and mirror, which are audited and deployed and cannot carry price or exposure caps.
 *
 * Same trust shape as `ENSComplianceMirror`: a message is accepted only from Sepolia's selector and the one
 * beacon address, ordering is by the source timestamp (a stale or repeated update is dropped without
 * reverting), and a revocation is keyed by the ENS node, not by the payload's address, because an expired
 * name has no owner.
 *
 * Unlike compliance, a mandate does not decay with age: a cap only ever restricts, and a cap that lapsed
 * into "no cap" would be the dangerous direction, while one that lapsed into "no bids" would stop an agent
 * for no reason. A mandate ends when the name is revoked or expires on Sepolia and that is published.
 *
 * FASTER, MORE CENTRALISED PATH: `submitAttestation` takes the same update signed by k of n configured
 * signers (EIP-712). CCIP latency was measured at about 19 minutes; the attestation exists so a mandate can
 * change on camera. It writes through the same function and follows the same ordering, so a later CCIP
 * message still wins and a signer set cannot entrench a stale cap.
 */
contract MandateMirror is CCIPReceiver, IMandateSource, EIP712 {
    uint64 public immutable sourceChainSelector;
    address public immutable sourceSender;
    uint256 public immutable attestationValidityWindow;
    uint256 public immutable attestationThreshold;
    address[] private _signers;

    struct Mandate {
        bool set;
        uint256 maxPrice;
        uint256 maxExposure;
        uint256 appliedAt;
    }

    mapping(address => Mandate) private _mandates;
    /// The agent each node last bound, so a revocation (whose payload may carry a zero owner) knows whom to clear.
    mapping(bytes32 => address) public boundOwner;
    mapping(bytes32 => uint256) public lastAppliedAt;

    bytes32 private constant ATTESTATION_TYPEHASH =
        keccak256("MandateAttestation(bytes32 node,address owner,bool valid,uint256 maxPrice,uint256 maxExposure,uint256 attestedAt)");

    struct MandateAttestation {
        bytes32 node;
        address owner;
        bool valid;
        uint256 maxPrice;
        uint256 maxExposure;
        uint256 attestedAt;
    }

    event MandateApplied(bytes32 indexed node, address indexed owner, bool valid, uint256 maxPrice, uint256 maxExposure, uint256 appliedAt, bool viaAttestation);
    event StaleUpdateDropped(bytes32 indexed node, uint256 timestamp, uint256 lastApplied);

    error ZeroAddress();
    error ZeroThreshold();
    error ThresholdExceedsSignerCount(uint256 threshold, uint256 signerCount);
    error DuplicateSigner(address signer);
    error UnauthorizedSourceChain(uint64 got, uint64 expected);
    error UnauthorizedSender(address got, address expected);
    error UnexpectedTokens();
    error AttestationTooOld(uint256 attestedAt, uint256 earliestAllowed);
    error AttestationTooFarInFuture(uint256 attestedAt, uint256 latestAllowed);
    error NotEnoughValidSignatures(uint256 valid, uint256 required);
    error SignaturesNotSortedOrDuplicate();
    error UnknownSigner(address recovered);

    constructor(
        address router,
        uint64 _sourceChainSelector,
        address _sourceSender,
        address[] memory signers,
        uint256 threshold,
        uint256 _attestationValidityWindow
    ) CCIPReceiver(router) EIP712("BoxBondMandateMirror", "1") {
        if (_sourceSender == address(0)) revert ZeroAddress();
        if (threshold == 0) revert ZeroThreshold();
        if (threshold > signers.length) revert ThresholdExceedsSignerCount(threshold, signers.length);
        for (uint256 i = 0; i < signers.length; i++) {
            if (signers[i] == address(0)) revert ZeroAddress();
            for (uint256 j = i + 1; j < signers.length; j++) {
                if (signers[i] == signers[j]) revert DuplicateSigner(signers[i]);
            }
        }
        sourceChainSelector = _sourceChainSelector;
        sourceSender = _sourceSender;
        attestationThreshold = threshold;
        attestationValidityWindow = _attestationValidityWindow;
        _signers = signers;
    }

    function attestationSigners() external view returns (address[] memory) {
        return _signers;
    }

    function mandateOf(address agent) external view override returns (bool set, uint256 maxPrice, uint256 maxExposure) {
        Mandate storage m = _mandates[agent];
        return (m.set, m.maxPrice, m.maxExposure);
    }

    function appliedAtOf(address agent) external view returns (uint256) {
        return _mandates[agent].appliedAt;
    }

    function hashMandateAttestation(MandateAttestation calldata a) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(ATTESTATION_TYPEHASH, a.node, a.owner, a.valid, a.maxPrice, a.maxExposure, a.attestedAt))
        );
    }

    function submitAttestation(MandateAttestation calldata a, bytes[] calldata signatures) external {
        if (a.attestedAt + attestationValidityWindow < block.timestamp) {
            revert AttestationTooOld(a.attestedAt, block.timestamp - attestationValidityWindow);
        }
        if (a.attestedAt > block.timestamp + attestationValidityWindow) {
            revert AttestationTooFarInFuture(a.attestedAt, block.timestamp + attestationValidityWindow);
        }
        if (a.valid && a.owner == address(0)) revert ZeroAddress();

        bytes32 digest = hashMandateAttestation(a);
        address previous = address(0);
        for (uint256 i = 0; i < signatures.length; i++) {
            address recovered = ECDSA.recover(digest, signatures[i]);
            if (recovered <= previous) revert SignaturesNotSortedOrDuplicate();
            previous = recovered;
            if (!_isSigner(recovered)) revert UnknownSigner(recovered);
        }
        if (signatures.length < attestationThreshold) revert NotEnoughValidSignatures(signatures.length, attestationThreshold);

        _apply(a.node, a.owner, a.valid, a.maxPrice, a.maxExposure, a.attestedAt, true);
    }

    function _isSigner(address account) private view returns (bool) {
        for (uint256 i = 0; i < _signers.length; i++) {
            if (_signers[i] == account) return true;
        }
        return false;
    }

    function _ccipReceive(Client.Any2EVMMessage memory message) internal override {
        if (message.sourceChainSelector != sourceChainSelector) {
            revert UnauthorizedSourceChain(message.sourceChainSelector, sourceChainSelector);
        }
        address sender = abi.decode(message.sender, (address));
        if (sender != sourceSender) revert UnauthorizedSender(sender, sourceSender);
        if (message.destTokenAmounts.length != 0) revert UnexpectedTokens();

        (bytes32 node, address owner, bool valid, uint256 maxPrice, uint256 maxExposure, uint256 sourceTimestamp) =
            abi.decode(message.data, (bytes32, address, bool, uint256, uint256, uint256));
        if (valid && owner == address(0)) revert ZeroAddress();

        _apply(node, owner, valid, maxPrice, maxExposure, sourceTimestamp, false);
    }

    function _apply(bytes32 node, address owner, bool valid, uint256 maxPrice, uint256 maxExposure, uint256 timestamp, bool viaAttestation) private {
        if (timestamp <= lastAppliedAt[node]) {
            emit StaleUpdateDropped(node, timestamp, lastAppliedAt[node]);
            return;
        }
        lastAppliedAt[node] = timestamp;

        address previous = boundOwner[node];
        if (previous != address(0) && (!valid || previous != owner)) delete _mandates[previous];

        boundOwner[node] = valid ? owner : address(0);
        if (valid) _mandates[owner] = Mandate({set: true, maxPrice: maxPrice, maxExposure: maxExposure, appliedAt: timestamp});

        emit MandateApplied(node, owner, valid, maxPrice, maxExposure, timestamp, viaAttestation);
    }
}
