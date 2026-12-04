// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MandateValidationHook, IEligibility} from "../contracts/MandateValidationHook.sol";
import {IMandateSource} from "../contracts/IMandateSource.sol";
import {FakeMandateSource, FakeEligibility} from "./doubles/MandateDoubles.sol";

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

contract MandateValidationHookTest is Test {
    uint256 constant Q96 = 1 << 96;
    uint256 constant UNIT = 1e6; // NGB has 6 decimals

    FakeMandateSource mandates;
    FakeEligibility eligibility;
    MandateValidationHook hook;
    address constant AUCTION = address(0xA0C7);
    address agent = address(0xA1);
    address agent2 = address(0xB2);

    // Cap: 5 HBAR (5e8 tinybar) per whole token; exposure 30 HBAR.
    uint256 constant CAP_PRICE = 5e8;
    uint256 constant CAP_EXPOSURE = 30e8;

    function setUp() public {
        mandates = new FakeMandateSource();
        eligibility = new FakeEligibility();
        hook = new MandateValidationHook(IMandateSource(address(mandates)), IEligibility(address(eligibility)), UNIT);
        hook.bindAuction(AUCTION);
        mandates.put(agent, true, CAP_PRICE, CAP_EXPOSURE);
        eligibility.allow(agent, true);
    }

    function _validate(address caller, uint256 maxPrice, uint128 amount, address owner, address sender) internal {
        vm.prank(caller);
        hook.validate(maxPrice, amount, owner, sender, "");
    }

    function _bid(uint256 maxPrice, uint128 amount) internal {
        _validate(AUCTION, maxPrice, amount, agent, agent);
    }

    /// The cap in the auction's units for the standard mandate.
    function _capQ96() internal pure returns (uint256) {
        return CAP_PRICE * Q96 / UNIT;
    }

    // ---- the happy path ---------------------------------------------------------------------------------------

    function test_aBidInsideTheMandateIsAcceptedAndRecorded() public {
        _bid(_capQ96(), 10e8);
        assertEq(hook.spent(agent), 10e8);
    }

    function test_aBidExactlyAtBothCapsIsAccepted() public {
        _bid(_capQ96(), uint128(CAP_EXPOSURE));
        assertEq(hook.spent(agent), CAP_EXPOSURE);
    }

    function test_exposureAccumulatesAcrossBids() public {
        _bid(_capQ96(), 10e8);
        _bid(_capQ96(), 15e8);
        assertEq(hook.spent(agent), 25e8);
    }

    function test_emitsWhatItAccepted() public {
        vm.expectEmit(true, false, false, true);
        emit MandateValidationHook.BidValidated(agent, _capQ96(), 4e8, 4e8);
        _bid(_capQ96(), 4e8);
    }

    function test_theEventCarriesTheRunningTotal() public {
        _bid(_capQ96(), 4e8);
        vm.expectEmit(true, false, false, true);
        emit MandateValidationHook.BidValidated(agent, _capQ96(), 6e8, 10e8);
        _bid(_capQ96(), 6e8);
    }

    // ---- price cap --------------------------------------------------------------------------------------------

    function test_aBidAboveThePriceCapRevertsWithBothNumbers() public {
        uint256 cap = _capQ96();
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.PriceAboveMandate.selector, cap + 1, cap));
        _bid(cap + 1, 1e8);
    }

    function test_aRejectedPriceChangesNothing() public {
        _bid(_capQ96(), 10e8);
        vm.expectRevert();
        _bid(_capQ96() + 1, 1e8);
        assertEq(hook.spent(agent), 10e8);
    }

    function test_theCapConversionUsesTheTokenUnit() public view {
        // 5e8 tinybar per whole token, 1e6 raw units per token: 500 tinybar per raw unit.
        assertEq(hook.priceCapQ96(5e8), 500 * Q96);
        // rounds down: 1 tinybar per token is 1e-6 tinybar per raw unit.
        assertEq(hook.priceCapQ96(1), Q96 / UNIT);
    }

    function test_aHugeCapSaturatesInsteadOfOverflowing() public view {
        assertEq(hook.priceCapQ96(type(uint256).max), type(uint256).max);
    }

    function test_everyCapFromTheCeilingUpSaturates() public view {
        uint256 ceiling = Math.mulDiv(type(uint256).max, UNIT, Q96);
        assertEq(hook.priceCapQ96(ceiling), type(uint256).max);
        assertEq(hook.priceCapQ96(ceiling + 1), type(uint256).max);
        assertEq(hook.priceCapQ96(ceiling + ceiling / 2), type(uint256).max);
        assertLt(hook.priceCapQ96(ceiling - 1), type(uint256).max);
    }

    function test_theLargestFittingCapStillConverts() public view {
        uint256 ceiling = type(uint256).max / Q96 * UNIT; // below the saturation point
        uint256 q = hook.priceCapQ96(ceiling);
        assertLe(q, type(uint256).max);
        assertGt(q, 0);
    }

    function test_aZeroPriceCapRejectsEveryBid() public {
        mandates.put(agent, true, 0, CAP_EXPOSURE);
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.PriceAboveMandate.selector, 1, 0));
        _bid(1, 1);
    }

    // ---- exposure cap -----------------------------------------------------------------------------------------

    function test_aBidThatWouldExceedTheExposureCapReverts() public {
        _bid(_capQ96(), 25e8);
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.ExposureAboveMandate.selector, 35e8, CAP_EXPOSURE));
        _bid(_capQ96(), 10e8);
    }

    function test_aRejectedExposureChangesNothing() public {
        _bid(_capQ96(), 25e8);
        vm.expectRevert();
        _bid(_capQ96(), 10e8);
        assertEq(hook.spent(agent), 25e8);
        _bid(_capQ96(), 5e8); // the remaining room is still usable
        assertEq(hook.spent(agent), 30e8);
    }

    function test_oneAgentsSpendingDoesNotUseAnothersRoom() public {
        mandates.put(agent2, true, CAP_PRICE, CAP_EXPOSURE);
        eligibility.allow(agent2, true);
        _bid(_capQ96(), 30e8);
        _validate(AUCTION, _capQ96(), 30e8, agent2, agent2);
        assertEq(hook.spent(agent2), 30e8);
    }

    function test_aZeroExposureCapRejectsEveryBid() public {
        mandates.put(agent, true, CAP_PRICE, 0);
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.ExposureAboveMandate.selector, 1, 0));
        _bid(_capQ96(), 1);
    }

    function test_aLoweredCapAppliesToTheNextBidWithSpendingKept() public {
        _bid(_capQ96(), 20e8);
        mandates.put(agent, true, CAP_PRICE, 25e8);
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.ExposureAboveMandate.selector, 30e8, 25e8));
        _bid(_capQ96(), 10e8);
        _bid(_capQ96(), 5e8);
    }

    function test_aRaisedCapAppliesToTheNextBid() public {
        _bid(_capQ96(), 30e8);
        mandates.put(agent, true, CAP_PRICE, 60e8);
        _bid(_capQ96(), 30e8);
        assertEq(hook.spent(agent), 60e8);
    }

    // ---- who may call, who may bid ------------------------------------------------------------------------------

    function test_onlyTheBoundAuctionMayCall() public {
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.NotAuction.selector, address(0xBAD)));
        _validate(address(0xBAD), _capQ96(), 1e8, agent, agent);
        assertEq(hook.spent(agent), 0, "a stranger cannot use up an agent's exposure");
    }

    function test_theBidderMustBeTheOwner() public {
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.SenderNotOwner.selector, agent2, agent));
        _validate(AUCTION, _capQ96(), 1e8, agent, agent2);
    }

    function test_anIneligibleOwnerIsRejected() public {
        eligibility.allow(agent, false);
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.NotEligible.selector, agent));
        _bid(_capQ96(), 1e8);
    }

    function test_eligibilityIsCheckedBeforeTheMandate() public {
        eligibility.allow(agent, false);
        mandates.put(agent, false, 0, 0);
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.NotEligible.selector, agent));
        _bid(1, 1);
    }

    function test_anOwnerWithoutAMandateIsRejected() public {
        eligibility.allow(agent2, true);
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.NoMandate.selector, agent2));
        _validate(AUCTION, 1, 1, agent2, agent2);
    }

    function test_aRevokedMandateStopsTheNextBid() public {
        _bid(_capQ96(), 1e8);
        mandates.put(agent, false, 0, 0);
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.NoMandate.selector, agent));
        _bid(_capQ96(), 1e8);
    }

    function test_regainingEligibilityAllowsBidsAgain() public {
        eligibility.allow(agent, false);
        vm.expectRevert();
        _bid(_capQ96(), 1e8);
        eligibility.allow(agent, true);
        _bid(_capQ96(), 1e8);
        assertEq(hook.spent(agent), 1e8);
    }

    // ---- binding ------------------------------------------------------------------------------------------------

    function test_theAuctionCanBeBoundOnlyOnce() public {
        vm.expectRevert(MandateValidationHook.AlreadyBound.selector);
        hook.bindAuction(address(0x1234));
    }

    function test_onlyTheDeployerMayBind() public {
        MandateValidationHook fresh = new MandateValidationHook(IMandateSource(address(mandates)), IEligibility(address(eligibility)), UNIT);
        vm.prank(address(0xBAD));
        vm.expectRevert(MandateValidationHook.NotDeployer.selector);
        fresh.bindAuction(AUCTION);
    }

    function test_bindingAZeroAuctionIsRefused() public {
        MandateValidationHook fresh = new MandateValidationHook(IMandateSource(address(mandates)), IEligibility(address(eligibility)), UNIT);
        vm.expectRevert(MandateValidationHook.ZeroAddress.selector);
        fresh.bindAuction(address(0));
    }

    function test_anUnboundHookRejectsEveryCaller() public {
        MandateValidationHook fresh = new MandateValidationHook(IMandateSource(address(mandates)), IEligibility(address(eligibility)), UNIT);
        vm.prank(address(0));
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.NotAuction.selector, address(0)));
        fresh.validate(1, 1, agent, agent, "");
    }

    function test_constructorRejectsBadConfiguration() public {
        vm.expectRevert(MandateValidationHook.ZeroAddress.selector);
        new MandateValidationHook(IMandateSource(address(0)), IEligibility(address(eligibility)), UNIT);
    }

    function test_constructorRejectsAZeroEligibilitySource() public {
        vm.expectRevert(MandateValidationHook.ZeroAddress.selector);
        new MandateValidationHook(IMandateSource(address(mandates)), IEligibility(address(0)), UNIT);
    }

    function test_constructorRejectsAZeroTokenUnit() public {
        vm.expectRevert(MandateValidationHook.ZeroTokenUnit.selector);
        new MandateValidationHook(IMandateSource(address(mandates)), IEligibility(address(eligibility)), 0);
    }

    // ---- properties -----------------------------------------------------------------------------------------------

    /// Whatever the sequence of bids and caps, an accepted bid never leaves spending above the cap that applied to it.
    function testFuzz_spendingNeverExceedsTheExposureCap(uint128[8] memory amounts, uint96 cap) public {
        mandates.put(agent, true, type(uint256).max, cap);
        uint256 q = type(uint256).max;
        for (uint256 i; i < amounts.length; i++) {
            vm.prank(AUCTION);
            try hook.validate(q, amounts[i], agent, agent, "") {
                assertLe(hook.spent(agent), cap);
            } catch {}
            assertLe(hook.spent(agent), cap);
        }
    }

    function testFuzz_aBidAbovetheCapNeverPasses(uint96 capPerToken, uint128 over) public {
        vm.assume(capPerToken > 0 && capPerToken < 1e12);
        mandates.put(agent, true, capPerToken, type(uint256).max);
        uint256 cap = hook.priceCapQ96(capPerToken);
        uint256 maxPrice = cap + 1 + uint256(over);
        vm.prank(AUCTION);
        vm.expectRevert();
        hook.validate(maxPrice, 1, agent, agent, "");
    }

    function testFuzz_aBidAtOrBelowTheCapPasses(uint96 capPerToken, uint256 frac) public {
        vm.assume(capPerToken > 0 && capPerToken < 1e12);
        mandates.put(agent, true, capPerToken, type(uint256).max);
        uint256 cap = hook.priceCapQ96(capPerToken);
        uint256 maxPrice = frac % (cap + 1);
        vm.prank(AUCTION);
        hook.validate(maxPrice, 1, agent, agent, "");
    }
}
