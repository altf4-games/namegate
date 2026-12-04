// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {RevenueBackedHook, IRevenueSource} from "../contracts/RevenueBackedHook.sol";
import {IEligibility} from "../contracts/MandateValidationHook.sol";
import {IMandateSource} from "../contracts/IMandateSource.sol";
import {FakeMandateSource, FakeEligibility, FakeRevenue} from "./doubles/MandateDoubles.sol";

contract RevenueBackedHookTest is Test {
    uint256 constant Q96 = 1 << 96;
    uint256 constant UNIT = 1e6;
    uint256 constant CAP_PRICE = 5e8;
    uint256 constant CAP_EXPOSURE = 30e8;
    uint256 constant ONE_X = 10_000;

    FakeMandateSource mandates;
    FakeEligibility eligibility;
    FakeRevenue revenue;
    RevenueBackedHook hook;
    address constant AUCTION = address(0xA0C7);
    address agent = address(0xA1);
    address agent2 = address(0xB2);

    function setUp() public {
        mandates = new FakeMandateSource();
        eligibility = new FakeEligibility();
        revenue = new FakeRevenue();
        hook = _hook(ONE_X);
        mandates.put(agent, true, CAP_PRICE, CAP_EXPOSURE);
        mandates.put(agent2, true, CAP_PRICE, CAP_EXPOSURE);
        eligibility.allow(agent, true);
        eligibility.allow(agent2, true);
        revenue.set(10e8); // the chip has proven 10 HBAR of revenue
    }

    function _hook(uint256 bps) internal returns (RevenueBackedHook h) {
        h = new RevenueBackedHook(IMandateSource(address(mandates)), IEligibility(address(eligibility)), IRevenueSource(address(revenue)), UNIT, bps);
        h.bindAuction(AUCTION);
    }

    function _cap() internal pure returns (uint256) {
        return CAP_PRICE * Q96 / UNIT;
    }

    function _bidAs(address who, uint128 amount) internal {
        vm.prank(AUCTION);
        hook.validate(_cap(), amount, who, who, "");
    }

    // ---- the revenue limit ---------------------------------------------------------------------------------------

    function test_aBidInsideTheRevenueLimitIsAcceptedAndCounted() public {
        _bidAs(agent, 4e8);
        assertEq(hook.totalCommitted(), 4e8);
        assertEq(hook.spent(agent), 4e8);
    }

    function test_theLimitIsTheCreditedRevenueTimesTheMultiple() public {
        assertEq(hook.revenueLimit(), 10e8);
        RevenueBackedHook h = _hook(15_000);
        assertEq(h.revenueLimit(), 15e8);
        revenue.set(3);
        assertEq(h.revenueLimit(), 4, "rounds down: 3 x 1.5 = 4.5");
    }

    function test_aBidExactlyAtTheLimitIsAccepted() public {
        _bidAs(agent, 10e8);
        assertEq(hook.totalCommitted(), 10e8);
    }

    function test_aBidOverTheLimitRevertsWithTheTotalAndTheLimit() public {
        _bidAs(agent, 6e8);
        vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.AboveRevenueLimit.selector, 11e8, 10e8));
        _bidAs(agent, 5e8);
    }

    function test_theLimitIsSharedByEveryBidder() public {
        _bidAs(agent, 7e8);
        vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.AboveRevenueLimit.selector, 11e8, 10e8));
        _bidAs(agent2, 4e8);
        _bidAs(agent2, 3e8);
        assertEq(hook.totalCommitted(), 10e8);
    }

    function test_moreProvenRevenueRaisesTheLimitForTheNextBid() public {
        _bidAs(agent, 10e8);
        vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.AboveRevenueLimit.selector, 10e8 + 1e6, 10e8));
        _bidAs(agent2, 1e6);
        revenue.set(10e8 + 1e6); // one more paid call settled by the chip
        _bidAs(agent2, 1e6);
        assertEq(hook.totalCommitted(), 10e8 + 1e6);
    }

    function test_noProvenRevenueMeansNoBid() public {
        revenue.set(0);
        vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.AboveRevenueLimit.selector, 1, 0));
        _bidAs(agent, 1);
    }

    function test_aRejectedBidChangesNothing() public {
        _bidAs(agent, 8e8);
        vm.expectRevert();
        _bidAs(agent, 3e8);
        assertEq(hook.totalCommitted(), 8e8);
        assertEq(hook.spent(agent), 8e8);
    }

    function test_theEventCarriesTheOwnersTotalTheCommittedTotalAndTheLimit() public {
        _bidAs(agent, 2e8);
        vm.expectEmit(true, false, false, true);
        emit RevenueBackedHook.BidValidated(agent, _cap(), 3e8, 5e8, 5e8, 10e8);
        _bidAs(agent, 3e8);
    }

    // ---- the mandate still applies, and comes first ----------------------------------------------------------------

    function test_thePriceCapStillApplies() public {
        vm.prank(AUCTION);
        vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.PriceAboveMandate.selector, _cap() + 1, _cap()));
        hook.validate(_cap() + 1, 1, agent, agent, "");
    }

    function test_theExposureCapStillApplies() public {
        revenue.set(100e8);
        _bidAs(agent, 25e8);
        vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.ExposureAboveMandate.selector, 35e8, CAP_EXPOSURE));
        _bidAs(agent, 10e8);
    }

    function test_aMandateRejectionIsReportedBeforeTheRevenueLimit() public {
        revenue.set(0);
        vm.prank(AUCTION);
        vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.PriceAboveMandate.selector, _cap() + 1, _cap()));
        hook.validate(_cap() + 1, 1, agent, agent, "");
    }

    function test_onlyTheBoundAuctionMayCall() public {
        vm.prank(address(0xBAD));
        vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.NotAuction.selector, address(0xBAD)));
        hook.validate(_cap(), 1, agent, agent, "");
        assertEq(hook.totalCommitted(), 0, "a stranger cannot use up the limit");
    }

    function test_theBidderMustBeTheOwner() public {
        vm.prank(AUCTION);
        vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.SenderNotOwner.selector, agent2, agent));
        hook.validate(_cap(), 1, agent, agent2, "");
    }

    function test_anIneligibleOwnerIsRejected() public {
        eligibility.allow(agent, false);
        vm.prank(AUCTION);
        vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.NotEligible.selector, agent));
        hook.validate(_cap(), 1, agent, agent, "");
    }

    function test_anOwnerWithoutAMandateIsRejected() public {
        mandates.put(agent, false, 0, 0);
        vm.prank(AUCTION);
        vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.NoMandate.selector, agent));
        hook.validate(_cap(), 1, agent, agent, "");
    }

    function test_thePriceCapConversionMatchesTheMandateHook() public view {
        assertEq(hook.priceCapQ96(5e8), 500 * Q96);
        assertEq(hook.priceCapQ96(type(uint256).max), type(uint256).max);
    }

    // ---- binding and configuration ---------------------------------------------------------------------------------

    function test_theAuctionCanBeBoundOnlyOnceAndOnlyByTheDeployer() public {
        vm.expectRevert(RevenueBackedHook.AlreadyBound.selector);
        hook.bindAuction(address(0x1234));
        RevenueBackedHook fresh = new RevenueBackedHook(IMandateSource(address(mandates)), IEligibility(address(eligibility)), IRevenueSource(address(revenue)), UNIT, ONE_X);
        vm.prank(address(0xBAD));
        vm.expectRevert(RevenueBackedHook.NotDeployer.selector);
        fresh.bindAuction(AUCTION);
        vm.expectRevert(RevenueBackedHook.ZeroAddress.selector);
        fresh.bindAuction(address(0));
    }

    function test_anUnboundHookRejectsEveryCaller() public {
        RevenueBackedHook fresh = new RevenueBackedHook(IMandateSource(address(mandates)), IEligibility(address(eligibility)), IRevenueSource(address(revenue)), UNIT, ONE_X);
        vm.prank(address(0));
        vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.NotAuction.selector, address(0)));
        fresh.validate(1, 1, agent, agent, "");
    }

    function test_constructorRejectsAZeroMandateSource() public {
        vm.expectRevert(RevenueBackedHook.ZeroAddress.selector);
        new RevenueBackedHook(IMandateSource(address(0)), IEligibility(address(eligibility)), IRevenueSource(address(revenue)), UNIT, ONE_X);
    }

    function test_constructorRejectsAZeroEligibilitySource() public {
        vm.expectRevert(RevenueBackedHook.ZeroAddress.selector);
        new RevenueBackedHook(IMandateSource(address(mandates)), IEligibility(address(0)), IRevenueSource(address(revenue)), UNIT, ONE_X);
    }

    function test_constructorRejectsAZeroRevenueSource() public {
        vm.expectRevert(RevenueBackedHook.ZeroAddress.selector);
        new RevenueBackedHook(IMandateSource(address(mandates)), IEligibility(address(eligibility)), IRevenueSource(address(0)), UNIT, ONE_X);
    }

    function test_constructorRejectsAZeroTokenUnit() public {
        vm.expectRevert(RevenueBackedHook.ZeroTokenUnit.selector);
        new RevenueBackedHook(IMandateSource(address(mandates)), IEligibility(address(eligibility)), IRevenueSource(address(revenue)), 0, ONE_X);
    }

    function test_constructorRejectsAZeroMultiple() public {
        vm.expectRevert(RevenueBackedHook.ZeroMultiple.selector);
        new RevenueBackedHook(IMandateSource(address(mandates)), IEligibility(address(eligibility)), IRevenueSource(address(revenue)), UNIT, 0);
    }

    // ---- properties ----------------------------------------------------------------------------------------------

    /// Whatever the bids and however the revenue grows, the committed total never exceeds the limit at the time of the
    /// last accepted bid, and so never exceeds the limit now (credited revenue only grows).
    function testFuzz_committedNeverExceedsTheRevenueLimit(uint64[10] memory amounts, uint64[10] memory revenueSteps, uint16 bps) public {
        vm.assume(bps > 0);
        RevenueBackedHook h = _hook(bps);
        mandates.put(agent, true, type(uint256).max, type(uint256).max);
        uint256 credited = 0;
        for (uint256 i; i < amounts.length; i++) {
            credited += revenueSteps[i];
            revenue.set(credited);
            vm.prank(AUCTION);
            try h.validate(type(uint256).max, amounts[i], agent, agent, "") {} catch {}
            assertLe(h.totalCommitted(), h.revenueLimit());
            assertEq(h.totalCommitted(), h.spent(agent));
        }
    }

    function testFuzz_aBidThatFitsIsAcceptedAndOneThatDoesNotIsRejected(uint64 credited, uint64 already, uint64 amount) public {
        revenue.set(credited);
        mandates.put(agent, true, type(uint256).max, type(uint256).max);
        vm.assume(already <= credited);
        if (already > 0) {
            vm.prank(AUCTION);
            hook.validate(type(uint256).max, already, agent, agent, "");
        }
        vm.prank(AUCTION);
        if (uint256(already) + amount <= credited) {
            hook.validate(type(uint256).max, amount, agent, agent, "");
            assertEq(hook.totalCommitted(), uint256(already) + amount);
        } else {
            vm.expectRevert(abi.encodeWithSelector(RevenueBackedHook.AboveRevenueLimit.selector, uint256(already) + amount, uint256(credited)));
            hook.validate(type(uint256).max, amount, agent, agent, "");
        }
    }
}
