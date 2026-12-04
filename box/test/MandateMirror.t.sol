// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Client} from "@chainlink/contracts-ccip/contracts/libraries/Client.sol";
import {MandateMirror} from "../contracts/MandateMirror.sol";

contract MandateMirrorTest is Test {
    MandateMirror mirror;
    address constant ROUTER = address(0xC0FFEE);
    address constant BEACON = address(0xBEAC04);
    uint64 constant SEPOLIA = 16015286601757825753;
    uint256 constant WINDOW = 600;

    uint256[3] keys = [uint256(0xA11CE), uint256(0xB0B), uint256(0xCA401)];
    address[] signers;

    address agentA = address(0xA1);
    address agentB = address(0xB2);
    bytes32 nodeA = keccak256("agent-a.namegate.eth");
    bytes32 nodeB = keccak256("agent-b.namegate.eth");

    function setUp() public {
        vm.warp(1_800_000_000);
        for (uint256 i; i < 3; i++) signers.push(vm.addr(keys[i]));
        mirror = new MandateMirror(ROUTER, SEPOLIA, BEACON, signers, 2, WINDOW);
    }

    // ---- helpers ---------------------------------------------------------------------------------------------

    function _msg(uint64 selector, address sender, bytes memory data, uint256 tokens) internal pure returns (Client.Any2EVMMessage memory m) {
        m.messageId = keccak256(data);
        m.sourceChainSelector = selector;
        m.sender = abi.encode(sender);
        m.data = data;
        m.destTokenAmounts = new Client.EVMTokenAmount[](tokens);
    }

    function _ccip(bytes32 node, address owner, bool valid, uint256 price, uint256 exposure, uint256 ts) internal {
        Client.Any2EVMMessage memory m = _msg(SEPOLIA, BEACON, abi.encode(node, owner, valid, price, exposure, ts), 0);
        vm.prank(ROUTER);
        mirror.ccipReceive(m);
    }

    function _att(bytes32 node, address owner, bool valid, uint256 price, uint256 exposure, uint256 at) internal pure returns (MandateMirror.MandateAttestation memory) {
        return MandateMirror.MandateAttestation(node, owner, valid, price, exposure, at);
    }

    /// Signatures by the signers at `idx`, ordered by recovered address as the contract requires.
    function _sigs(MandateMirror.MandateAttestation memory a, uint256[] memory idx) internal view returns (bytes[] memory out) {
        bytes32 digest = mirror.hashMandateAttestation(a);
        uint256 n = idx.length;
        address[] memory addrs = new address[](n);
        bytes[] memory raw = new bytes[](n);
        for (uint256 i; i < n; i++) {
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(keys[idx[i]], digest);
            addrs[i] = vm.addr(keys[idx[i]]);
            raw[i] = abi.encodePacked(r, s, v);
        }
        for (uint256 i; i < n; i++) for (uint256 j = i + 1; j < n; j++) {
            if (addrs[j] < addrs[i]) {
                (addrs[i], addrs[j]) = (addrs[j], addrs[i]);
                (raw[i], raw[j]) = (raw[j], raw[i]);
            }
        }
        return raw;
    }

    function _idx(uint256 a, uint256 b) internal pure returns (uint256[] memory i) {
        i = new uint256[](2);
        i[0] = a;
        i[1] = b;
    }

    function _mandate(address who) internal view returns (bool set, uint256 price, uint256 exposure) {
        return mirror.mandateOf(who);
    }

    // ---- CCIP path -------------------------------------------------------------------------------------------

    function test_ccipAppliesAMandate() public {
        _ccip(nodeA, agentA, true, 50e8, 300e8, 1_799_999_000);
        (bool set, uint256 price, uint256 exposure) = _mandate(agentA);
        assertTrue(set);
        assertEq(price, 50e8);
        assertEq(exposure, 300e8);
        assertEq(mirror.appliedAtOf(agentA), 1_799_999_000);
        assertEq(mirror.boundOwner(nodeA), agentA);
    }

    function test_noMandateUntilOneIsApplied() public view {
        (bool set, uint256 price, uint256 exposure) = _mandate(agentA);
        assertFalse(set);
        assertEq(price, 0);
        assertEq(exposure, 0);
    }

    function test_onlyTheRouterMayDeliver() public {
        Client.Any2EVMMessage memory m = _msg(SEPOLIA, BEACON, abi.encode(nodeA, agentA, true, uint256(1), uint256(1), uint256(5)), 0);
        vm.expectRevert();
        mirror.ccipReceive(m);
    }

    function test_wrongSourceChainReverts() public {
        Client.Any2EVMMessage memory m = _msg(SEPOLIA + 1, BEACON, abi.encode(nodeA, agentA, true, uint256(1), uint256(1), uint256(5)), 0);
        vm.prank(ROUTER);
        vm.expectRevert(abi.encodeWithSelector(MandateMirror.UnauthorizedSourceChain.selector, SEPOLIA + 1, SEPOLIA));
        mirror.ccipReceive(m);
    }

    function test_wrongSenderReverts() public {
        Client.Any2EVMMessage memory m = _msg(SEPOLIA, address(0xBAD), abi.encode(nodeA, agentA, true, uint256(1), uint256(1), uint256(5)), 0);
        vm.prank(ROUTER);
        vm.expectRevert(abi.encodeWithSelector(MandateMirror.UnauthorizedSender.selector, address(0xBAD), BEACON));
        mirror.ccipReceive(m);
    }

    function test_tokensAttachedReverts() public {
        Client.Any2EVMMessage memory m = _msg(SEPOLIA, BEACON, abi.encode(nodeA, agentA, true, uint256(1), uint256(1), uint256(5)), 1);
        vm.prank(ROUTER);
        vm.expectRevert(MandateMirror.UnexpectedTokens.selector);
        mirror.ccipReceive(m);
    }

    function test_validMandateForZeroOwnerReverts() public {
        Client.Any2EVMMessage memory m = _msg(SEPOLIA, BEACON, abi.encode(nodeA, address(0), true, uint256(1), uint256(1), uint256(5)), 0);
        vm.prank(ROUTER);
        vm.expectRevert(MandateMirror.ZeroAddress.selector);
        mirror.ccipReceive(m);
    }

    function test_aNewerUpdateReplacesTheCaps() public {
        _ccip(nodeA, agentA, true, 50e8, 300e8, 1000);
        _ccip(nodeA, agentA, true, 20e8, 100e8, 2000);
        (, uint256 price, uint256 exposure) = _mandate(agentA);
        assertEq(price, 20e8);
        assertEq(exposure, 100e8);
    }

    function test_aStaleUpdateIsDroppedWithoutReverting() public {
        _ccip(nodeA, agentA, true, 20e8, 100e8, 2000);
        vm.expectEmit(true, false, false, true);
        emit MandateMirror.StaleUpdateDropped(nodeA, 1000, 2000);
        _ccip(nodeA, agentA, true, 99e8, 999e8, 1000);
        (, uint256 price, uint256 exposure) = _mandate(agentA);
        assertEq(price, 20e8, "a delayed older message must not undo a newer cap");
        assertEq(exposure, 100e8);
    }

    function test_aRepeatedTimestampIsDropped() public {
        _ccip(nodeA, agentA, true, 20e8, 100e8, 2000);
        _ccip(nodeA, agentA, true, 99e8, 999e8, 2000);
        (, uint256 price,) = _mandate(agentA);
        assertEq(price, 20e8);
    }

    function test_revocationClearsTheBoundAgentEvenWhenThePayloadOwnerIsZero() public {
        _ccip(nodeA, agentA, true, 50e8, 300e8, 1000);
        _ccip(nodeA, address(0), false, 0, 0, 2000);
        (bool set,,) = _mandate(agentA);
        assertFalse(set, "an expired name carries a zero owner; the agent it bound must still be cleared");
        assertEq(mirror.boundOwner(nodeA), address(0));
    }

    function test_aRevocationThatStillNamesTheOwnerClearsItToo() public {
        // The beacon reports an untrusted resolver as invalid while the registry still returns the owner.
        _ccip(nodeA, agentA, true, 50e8, 300e8, 1000);
        _ccip(nodeA, agentA, false, 0, 0, 2000);
        (bool set,,) = _mandate(agentA);
        assertFalse(set);
        assertEq(mirror.boundOwner(nodeA), address(0), "nothing stays bound to a revoked name");
        // Applying a mandate for another agent later must not resurrect or disturb the old one.
        _ccip(nodeA, agentB, true, 1e8, 1e8, 3000);
        (bool setA,,) = _mandate(agentA);
        assertFalse(setA);
    }

    function test_revocationDoesNotTouchAnotherAgent() public {
        _ccip(nodeA, agentA, true, 50e8, 300e8, 1000);
        _ccip(nodeB, agentB, true, 10e8, 40e8, 1000);
        _ccip(nodeA, address(0), false, 0, 0, 2000);
        (bool setB,,) = _mandate(agentB);
        assertTrue(setB);
    }

    function test_aNameChangingHandsClearsThePreviousAgent() public {
        _ccip(nodeA, agentA, true, 50e8, 300e8, 1000);
        _ccip(nodeA, agentB, true, 10e8, 40e8, 2000);
        (bool setA,,) = _mandate(agentA);
        (bool setB, uint256 priceB,) = _mandate(agentB);
        assertFalse(setA);
        assertTrue(setB);
        assertEq(priceB, 10e8);
    }

    function test_theSameAgentRepublishedKeepsItsMandate() public {
        _ccip(nodeA, agentA, true, 50e8, 300e8, 1000);
        _ccip(nodeA, agentA, true, 60e8, 300e8, 2000);
        (bool set, uint256 price,) = _mandate(agentA);
        assertTrue(set);
        assertEq(price, 60e8);
    }

    function test_theZeroCapIsAMandateThatAllowsNothing() public {
        _ccip(nodeA, agentA, true, 0, 0, 1000);
        (bool set, uint256 price, uint256 exposure) = _mandate(agentA);
        assertTrue(set);
        assertEq(price, 0);
        assertEq(exposure, 0);
    }

    // ---- attestation path ------------------------------------------------------------------------------------

    function test_attestationWithEnoughSignersApplies() public {
        MandateMirror.MandateAttestation memory a = _att(nodeA, agentA, true, 7e8, 70e8, block.timestamp);
        mirror.submitAttestation(a, _sigs(a, _idx(0, 2)));
        (bool set, uint256 price, uint256 exposure) = _mandate(agentA);
        assertTrue(set);
        assertEq(price, 7e8);
        assertEq(exposure, 70e8);
    }

    function test_attestationWithTooFewSignersReverts() public {
        MandateMirror.MandateAttestation memory a = _att(nodeA, agentA, true, 7e8, 70e8, block.timestamp);
        uint256[] memory one = new uint256[](1);
        bytes[] memory s = _sigs(a, one);
        vm.expectRevert(abi.encodeWithSelector(MandateMirror.NotEnoughValidSignatures.selector, 1, 2));
        mirror.submitAttestation(a, s);
    }

    function test_attestationFromAnUnknownSignerReverts() public {
        MandateMirror.MandateAttestation memory a = _att(nodeA, agentA, true, 7e8, 70e8, block.timestamp);
        bytes32 digest = mirror.hashMandateAttestation(a);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(0xDEAD, digest);
        bytes[] memory sigs = new bytes[](2);
        (uint8 v0, bytes32 r0, bytes32 s0) = vm.sign(keys[0], digest);
        sigs[0] = abi.encodePacked(r0, s0, v0);
        sigs[1] = abi.encodePacked(r, s, v);
        if (vm.addr(0xDEAD) < vm.addr(keys[0])) (sigs[0], sigs[1]) = (sigs[1], sigs[0]);
        vm.expectRevert(abi.encodeWithSelector(MandateMirror.UnknownSigner.selector, vm.addr(0xDEAD)));
        mirror.submitAttestation(a, sigs);
    }

    function test_attestationWithADuplicateSignatureReverts() public {
        MandateMirror.MandateAttestation memory a = _att(nodeA, agentA, true, 7e8, 70e8, block.timestamp);
        bytes32 digest = mirror.hashMandateAttestation(a);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(keys[0], digest);
        bytes[] memory sigs = new bytes[](2);
        sigs[0] = abi.encodePacked(r, s, v);
        sigs[1] = sigs[0];
        vm.expectRevert(MandateMirror.SignaturesNotSortedOrDuplicate.selector);
        mirror.submitAttestation(a, sigs);
    }

    function test_attestationSignedForOtherValuesReverts() public {
        MandateMirror.MandateAttestation memory signed = _att(nodeA, agentA, true, 7e8, 70e8, block.timestamp);
        bytes[] memory sigs = _sigs(signed, _idx(0, 1));
        MandateMirror.MandateAttestation memory forged = _att(nodeA, agentA, true, 7e8, 7000e8, block.timestamp);
        vm.expectRevert();
        mirror.submitAttestation(forged, sigs);
    }

    function test_attestationTooOldReverts() public {
        MandateMirror.MandateAttestation memory a = _att(nodeA, agentA, true, 7e8, 70e8, block.timestamp - WINDOW - 1);
        bytes[] memory sigs = _sigs(a, _idx(0, 1));
        vm.expectRevert(abi.encodeWithSelector(MandateMirror.AttestationTooOld.selector, a.attestedAt, block.timestamp - WINDOW));
        mirror.submitAttestation(a, sigs);
    }

    function test_attestationFromTheFutureReverts() public {
        MandateMirror.MandateAttestation memory a = _att(nodeA, agentA, true, 7e8, 70e8, block.timestamp + WINDOW + 1);
        bytes[] memory sigs = _sigs(a, _idx(0, 1));
        vm.expectRevert(abi.encodeWithSelector(MandateMirror.AttestationTooFarInFuture.selector, a.attestedAt, block.timestamp + WINDOW));
        mirror.submitAttestation(a, sigs);
    }

    function test_attestedValidMandateForZeroOwnerReverts() public {
        MandateMirror.MandateAttestation memory a = _att(nodeA, address(0), true, 7e8, 70e8, block.timestamp);
        bytes[] memory sigs = _sigs(a, _idx(0, 1));
        vm.expectRevert(MandateMirror.ZeroAddress.selector);
        mirror.submitAttestation(a, sigs);
    }

    function test_aLaterCcipMessageOverridesAnAttestation() public {
        MandateMirror.MandateAttestation memory a = _att(nodeA, agentA, true, 7e8, 70e8, block.timestamp - 100);
        mirror.submitAttestation(a, _sigs(a, _idx(0, 1)));
        _ccip(nodeA, agentA, true, 3e8, 30e8, block.timestamp);
        (, uint256 price, uint256 exposure) = _mandate(agentA);
        assertEq(price, 3e8);
        assertEq(exposure, 30e8);
    }

    function test_anAttestationOlderThanTheAppliedUpdateIsDropped() public {
        _ccip(nodeA, agentA, true, 3e8, 30e8, block.timestamp);
        MandateMirror.MandateAttestation memory a = _att(nodeA, agentA, true, 7e8, 70e8, block.timestamp - 10);
        mirror.submitAttestation(a, _sigs(a, _idx(0, 1)));
        (, uint256 price,) = _mandate(agentA);
        assertEq(price, 3e8, "a signer set cannot walk a cap back to an older, looser value");
    }

    function test_attestedRevocationClearsTheAgent() public {
        _ccip(nodeA, agentA, true, 50e8, 300e8, block.timestamp - 100);
        MandateMirror.MandateAttestation memory a = _att(nodeA, address(0), false, 0, 0, block.timestamp);
        mirror.submitAttestation(a, _sigs(a, _idx(1, 2)));
        (bool set,,) = _mandate(agentA);
        assertFalse(set);
    }

    // ---- construction ----------------------------------------------------------------------------------------

    // One expectation per test: a second `expectRevert` before any call silently replaces the first.
    function test_constructorRejectsAZeroBeacon() public {
        vm.expectRevert(MandateMirror.ZeroAddress.selector);
        new MandateMirror(ROUTER, SEPOLIA, address(0), signers, 2, WINDOW);
    }

    function test_constructorRejectsAZeroThreshold() public {
        vm.expectRevert(MandateMirror.ZeroThreshold.selector);
        new MandateMirror(ROUTER, SEPOLIA, BEACON, signers, 0, WINDOW);
    }

    function test_constructorRejectsAThresholdAboveTheSignerCount() public {
        vm.expectRevert(abi.encodeWithSelector(MandateMirror.ThresholdExceedsSignerCount.selector, 4, 3));
        new MandateMirror(ROUTER, SEPOLIA, BEACON, signers, 4, WINDOW);
    }

    function test_constructorRejectsDuplicateSigners() public {
        address[] memory dup = new address[](2);
        dup[0] = signers[0];
        dup[1] = signers[0];
        vm.expectRevert(abi.encodeWithSelector(MandateMirror.DuplicateSigner.selector, signers[0]));
        new MandateMirror(ROUTER, SEPOLIA, BEACON, dup, 1, WINDOW);
    }

    function test_constructorRejectsAZeroSigner() public {
        address[] memory zero = new address[](1);
        vm.expectRevert(MandateMirror.ZeroAddress.selector);
        new MandateMirror(ROUTER, SEPOLIA, BEACON, zero, 1, WINDOW);
    }

    function test_configurationIsReadable() public view {
        assertEq(mirror.sourceChainSelector(), SEPOLIA);
        assertEq(mirror.sourceSender(), BEACON);
        assertEq(mirror.attestationThreshold(), 2);
        assertEq(mirror.attestationValidityWindow(), WINDOW);
        assertEq(mirror.attestationSigners().length, 3);
    }
}
