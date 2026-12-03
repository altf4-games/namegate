// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {BondServicer} from "../contracts/BondServicer.sol";
import {MockTrust, MockHss, ReentrantOperator, RejectsFunds} from "./doubles/Doubles.sol";
import {CouponDistributor} from "../../contracts/hedera/CouponDistributor.sol";
import {FakeBondCoupons, FakeControlList} from "../../contracts/test/CouponDistributorDoubles.sol";

/// Accounting tests for the servicer with the trust contract and the Schedule Service replaced by doubles
/// (see doubles/Doubles.sol for what that can and cannot prove). Money is tinybar-like integers.
contract BondServicerTest is Test {
    BondServicer s;
    MockTrust trust;
    MockHss hss;
    CouponDistributor distributor;

    address constant ISSUER = address(0x155);
    address constant OPERATOR = address(0x0e8);
    address constant PAYER = address(0xBEEF);
    bytes32 constant EK = keccak256("chip");
    uint256 constant DUE = 100;
    uint256 constant PERIOD = 1 days;
    uint256 constant COUPONS = 3;
    address constant HSS = address(0x16b);

    event BatchSettled(uint256 indexed nonce, bytes32 root, uint256 attested, uint256 credited, uint256 toReserve, uint256 toOperator);
    event CouponPaid(uint256 indexed index, uint256 due, uint256 paid, uint256 shortfall);
    event Scheduled(uint256 expiry);
    event ScheduleFailed(int64 rc, bool callOk);
    event Matured();
    event FeesObserved(uint256 amount);

    function setUp() public {
        trust = new MockTrust();
        vm.etch(HSS, address(new MockHss()).code);
        hss = MockHss(HSS);
        distributor = new CouponDistributor(address(new FakeBondCoupons()), address(new FakeControlList()), 1);
        s = new BondServicer(address(trust), EK, address(distributor), ISSUER, OPERATOR, DUE, PERIOD, COUPONS);
        vm.deal(PAYER, 1_000_000);
    }

    // ---- helpers ------------------------------------------------------------------------------------

    function _cash(uint256 amount) internal {
        vm.prank(PAYER);
        (bool ok,) = address(s).call{value: amount}("");
        require(ok);
    }

    function _settle(uint256 total) internal returns (uint256) {
        return s.settleBatch(keccak256(abi.encode("root", trust.nonce())), total, hex"00");
    }

    /// cash arrives and an attested batch for the same amount settles
    function _revenue(uint256 amount) internal returns (uint256) {
        _cash(amount);
        return _settle(amount);
    }

    /// Any ordinary call reconciles the books; a zero top-up is the cheapest one.
    function _bookFees() internal {
        vm.prank(PAYER);
        s.fundExecution{value: 0}();
    }

    function _tick() internal {
        vm.prank(address(s));
        s.payCoupon();
    }

    function _start() internal {
        vm.prank(ISSUER);
        s.start(PERIOD);
    }

    // ---- the waterfall: reserve first -------------------------------------------------------------------

    function test_theReserveFillsBeforeTheOperatorGetsAnything() public {
        _revenue(150);
        assertEq(s.reserve(), 100);
        assertEq(s.operatorOwed(), 50);
    }

    function test_revenueBelowTheTargetAllGoesToTheReserve() public {
        _revenue(60);
        assertEq(s.reserve(), 60);
        assertEq(s.operatorOwed(), 0);
        _revenue(70);
        assertEq(s.reserve(), 100);
        assertEq(s.operatorOwed(), 30);
    }

    function test_theBatchEventSaysWhereTheMoneyWent() public {
        _cash(150);
        vm.expectEmit(true, false, false, true);
        emit BatchSettled(0, keccak256(abi.encode("root", uint256(0))), 150, 150, 100, 50);
        _settle(150);
    }

    function test_creditIsCappedByTheCashActuallyHeld() public {
        _cash(300);
        assertEq(_settle(1000), 300);
        assertEq(s.totalCredited(), 300);
        assertEq(s.reserve() + s.operatorOwed(), 300);
    }

    function test_cashWithoutAnAttestedBatchIsNotRevenue() public {
        _cash(500);
        assertEq(s.reserve(), 0);
        assertEq(s.operatorOwed(), 0);
        assertEq(s.unaccounted(), 500);
        vm.prank(OPERATOR);
        vm.expectRevert(BondServicer.NothingOwed.selector);
        s.withdrawOperator();
    }

    function test_aBatchAttestingMoreThanTheCashLeavesNoPhantomRevenue() public {
        _revenue(100);
        // a second batch attests 500 but no new cash has arrived
        assertEq(s.settleBatch(keccak256("r2"), 500, hex"00"), 0);
        assertEq(s.totalCredited(), 100);
    }

    function test_aBatchTheTrustContractRejectsChangesNothing() public {
        _cash(100);
        trust.setRejects(true);
        vm.expectRevert(MockTrust.Rejected.selector);
        s.settleBatch(keccak256("r"), 100, hex"00");
        assertEq(s.reserve(), 0);
        assertEq(s.totalCredited(), 0);
        assertEq(s.unaccounted(), 100);
    }

    function test_theServicerPresentsItselfAsTheBondWithTheChipItWasBuiltFor() public {
        _revenue(10);
        assertEq(trust.lastCaller(), address(s));
        assertEq(trust.lastEkHash(), EK);
        assertEq(trust.lastTotal(), 10);
    }

    function test_unattestedCashIsPickedUpByALaterBatch() public {
        _cash(300);
        assertEq(s.settleBatch(keccak256("r"), 120, hex"00"), 120);
        assertEq(s.unaccounted(), 180);
        assertEq(s.settleBatch(keccak256("r2"), 500, hex"00"), 180);
    }

    // ---- topping up and the execution fund ----------------------------------------------------------------

    function test_aTopUpGoesToTheReserveAndIsCountedSeparatelyFromRevenue() public {
        vm.prank(PAYER);
        s.topUpReserve{value: 250}();
        assertEq(s.reserve(), 250);
        assertEq(s.totalToppedUp(), 250);
        assertEq(s.totalCredited(), 0);
    }

    function test_theExecutionFundIsNotReserve() public {
        vm.prank(PAYER);
        s.fundExecution{value: 40}();
        assertEq(s.gasFund(), 40);
        assertEq(s.reserve(), 0);
        assertEq(s.unaccounted(), 0);
    }

    // ---- the coupon tick -----------------------------------------------------------------------------------------

    function test_aCouponIsPaidInFullFromAnExactReserve() public {
        _revenue(100);
        vm.expectEmit(true, false, false, true);
        emit CouponPaid(0, 100, 100, 0);
        _tick();
        assertEq(address(distributor).balance, 100);
        assertEq(s.reserve(), 0);
        assertEq(s.arrears(), 0);
        assertFalse(s.sweep());
    }

    function test_aShortReservePaysWhatExistsAndRecordsTheShortfall() public {
        _revenue(30);
        vm.expectEmit(true, false, false, true);
        emit CouponPaid(0, 100, 30, 70);
        _tick();
        assertEq(address(distributor).balance, 30);
        assertEq(s.reserve(), 0);
        assertEq(s.arrears(), 70);
        assertTrue(s.sweep());
    }

    function test_anEmptyReserveStillDoesNotRevertAndStillSchedulesTheNextCall() public {
        _start();
        uint256 before = hss.callCount();
        _tick();
        assertEq(address(distributor).balance, 0);
        assertEq(s.arrears(), 100);
        assertTrue(s.sweep());
        assertEq(hss.callCount(), before + 1);
    }

    function test_aSurplusReserveKeepsTheRestForLater() public {
        vm.prank(PAYER);
        s.topUpReserve{value: 250}();
        _tick();
        assertEq(address(distributor).balance, 100);
        assertEq(s.reserve(), 150);
        assertFalse(s.sweep());
    }

    function test_afterAMissAllRevenueGoesToTheReserveUntilThePaymentIsMadeInFull() public {
        _revenue(30);
        _tick(); // pays 30, arrears 70, sweep on
        assertTrue(s.sweep());
        _revenue(120); // sweep: everything senior, operator gets nothing even though 120 > 100
        assertEq(s.reserve(), 120);
        assertEq(s.operatorOwed(), 0);
        _revenue(50);
        assertEq(s.reserve(), 170);
        assertEq(s.operatorOwed(), 0);
    }

    function test_theSweepFlipsBackOnceDueAndArrearsAreCovered() public {
        _revenue(30);
        _tick(); // arrears 70
        _revenue(170); // reserve 170 = due 100 + arrears 70
        _tick();
        assertEq(address(distributor).balance, 30 + 170);
        assertEq(s.arrears(), 0);
        assertFalse(s.sweep());
        _revenue(150); // reserve-first again, operator gets the remainder
        assertEq(s.reserve(), 100);
        assertEq(s.operatorOwed(), 50);
    }

    function test_arrearsAccumulateAcrossMissedCoupons() public {
        _tick();
        _tick();
        assertEq(s.arrears(), 200);
        assertTrue(s.sweep());
        _revenue(60);
        _tick(); // third coupon: due 100 + arrears 200 = 300, pays 60
        assertEq(s.arrears(), 240);
    }

    function test_theTargetIsTheCouponPlusArrears() public {
        assertEq(s.target(), 100);
        _tick(); // missed: arrears 100
        assertEq(s.target(), 200);
        _tick();
        assertEq(s.target(), 300);
        vm.prank(ISSUER);
        s.setCouponDue(150);
        assertEq(s.target(), 350);
    }

    function test_onlyTheSchedulerMayRunTheTick() public {
        vm.expectRevert(BondServicer.NotScheduler.selector);
        s.payCoupon();
        vm.prank(OPERATOR);
        vm.expectRevert(BondServicer.NotScheduler.selector);
        s.payCoupon();
    }

    function test_theTickSchedulesTheNextCallToItselfWithTheGasTheScheduleServiceNeeds() public {
        // vm.getBlockTimestamp() instead of block.timestamp: under via_ir the optimiser moves plain reads across vm.warp.
        uint256 t0 = vm.getBlockTimestamp();
        _start();
        MockHss.Call memory c = hss.last();
        assertEq(c.to, address(s));
        assertEq(c.expiry, t0 + PERIOD);
        assertEq(c.gasLimit, 2_000_000);
        assertEq(c.value, 0);
        assertEq(c.data, abi.encodeCall(BondServicer.payCoupon, ()));
        vm.warp(t0 + PERIOD);
        _tick();
        assertEq(hss.last().expiry, t0 + 2 * PERIOD);
    }

    function test_noCallIsScheduledAfterTheLastCoupon() public {
        _start();
        _tick();
        _tick();
        uint256 calls = hss.callCount();
        vm.expectEmit(false, false, false, false);
        emit Matured();
        _tick();
        assertEq(hss.callCount(), calls);
        assertFalse(s.running());
        assertEq(s.couponsDone(), COUPONS);
    }

    // ---- when scheduling fails ------------------------------------------------------------------------------------

    function test_aScheduleFailureEndsTheChainButTheCouponIsStillPaid() public {
        _revenue(100);
        _start();
        hss.setRc(-1);
        vm.expectEmit(false, false, false, true);
        emit ScheduleFailed(-1, true);
        _tick();
        assertEq(address(distributor).balance, 100);
        assertFalse(s.running());
    }

    function test_aScheduleServiceThatRevertsDoesNotRevertTheTick() public {
        _revenue(100);
        _start();
        hss.setReverts(true);
        vm.expectEmit(false, false, false, true);
        emit ScheduleFailed(0, false);
        _tick();
        assertEq(address(distributor).balance, 100);
        assertFalse(s.running());
    }

    function test_aDeadChainCanBeRestartedByAnyoneAndOnlyThen() public {
        _start();
        vm.expectRevert(BondServicer.AlreadyRunning.selector);
        s.kick();
        hss.setRc(-1);
        _tick();
        assertFalse(s.running());
        hss.setRc(0);
        vm.prank(PAYER);
        s.kick();
        assertTrue(s.running());
    }

    function test_aMaturedBondCannotBeRestarted() public {
        _start();
        _tick();
        _tick();
        _tick();
        vm.expectRevert(BondServicer.AlreadyMatured.selector);
        s.kick();
    }

    function test_onlyTheIssuerStartsTheChain() public {
        vm.expectRevert(BondServicer.NotIssuer.selector);
        s.start(1);
        _start();
        vm.prank(ISSUER);
        vm.expectRevert(BondServicer.AlreadyRunning.selector);
        s.start(1);
    }

    function test_aStartThatTheScheduleServiceRefusesRevertsSoTheIssuerSeesIt() public {
        hss.setRc(-1);
        vm.prank(ISSUER);
        vm.expectRevert(abi.encodeWithSelector(BondServicer.ScheduleRefused.selector, int64(-1)));
        s.start(PERIOD);
    }

    function test_aDistributorThatRefusesFundsDoesNotRevertTheTick() public {
        RejectsFunds sink = new RejectsFunds();
        BondServicer t = new BondServicer(address(trust), EK, address(sink), ISSUER, OPERATOR, DUE, PERIOD, COUPONS);
        vm.deal(address(t), 100);
        t.settleBatch(keccak256("r"), 100, hex"00");
        assertEq(t.reserve(), 100);
        vm.prank(address(t));
        t.payCoupon();
        assertEq(t.reserve(), 100, "the money stays in the reserve");
        assertEq(t.arrears(), 100);
        assertTrue(t.sweep());
        assertEq(t.totalToDistributor(), 0);
    }

    // ---- scheduling fees come out of the contract's own balance -----------------------------------------------------

    function test_aFeeIsTakenFromTheExecutionFundFirst() public {
        vm.prank(PAYER);
        s.fundExecution{value: 50}();
        _revenue(150);
        vm.deal(address(s), address(s).balance - 20);
        _tick();
        assertEq(address(distributor).balance, 100);
        assertEq(s.pendingFees(), 20, "the tick does not book fees: its balance is held down while it runs");
        vm.expectEmit(false, false, false, true);
        emit FeesObserved(20);
        _bookFees();
        assertEq(s.gasFund(), 30);
        assertEq(s.reserve(), 0);
        assertEq(s.operatorOwed(), 50);
    }

    function test_afterTheExecutionFundTheOperatorBearsTheFeeBeforeTheReserve() public {
        vm.prank(PAYER);
        s.fundExecution{value: 10}();
        _revenue(130); // reserve 100, operator 30
        vm.deal(address(s), address(s).balance - 25); // fee 25: 10 from the fund, 15 from the operator
        _tick();
        _bookFees();
        assertEq(s.gasFund(), 0);
        assertEq(s.operatorOwed(), 15);
        assertEq(address(distributor).balance, 100);
    }

    /// What the live chain showed (Hedera testnet, see the notes): the Schedule Service holds gasLimit x gasPrice off
    /// the contract's balance while the tick runs, then charges the real fee and refunds the rest afterwards. The tick
    /// must not book the hold as a fee, and the refund must not turn into cash that a batch could credit as revenue.
    function test_aHoldThenRefundIsNotBookedAsAFeeAndNotCreditedAsRevenue() public {
        vm.prank(PAYER);
        s.fundExecution{value: 1000}();
        _revenue(100);
        uint256 hold = 334;
        uint256 fee = 253;
        uint256 balanceBefore = address(s).balance;
        vm.deal(address(s), balanceBefore - hold); // held while the tick runs
        _tick();
        assertEq(address(distributor).balance, 100, "the coupon is paid while the hold is in place");
        assertEq(s.gasFund(), 1000, "the tick did not book the hold as a lost fee");
        vm.deal(address(s), address(s).balance + (hold - fee)); // refund of the unused part
        assertEq(s.unaccounted(), 0, "the refund is not unattributed cash");
        assertEq(s.pendingFees(), fee, "only the real fee is outstanding");
        _bookFees();
        assertEq(s.gasFund(), 1000 - fee);
        assertEq(s.unaccounted(), 0);
        // a batch attesting more than the cash that really arrived credits nothing for the refund
        assertEq(s.settleBatch(keccak256("r"), 500, hex"00"), 0);
        assertEq(s.totalCredited(), 100);
    }

    function test_aFeeLargerThanFundAndOperatorOwedReachesTheReserveLast() public {
        _revenue(100);
        vm.deal(address(s), address(s).balance - 40);
        _tick();
        assertEq(address(distributor).balance, 60);
        assertEq(s.arrears(), 40);
    }

    function test_aStaleTickAfterMaturityChangesNothing() public {
        _revenue(100);
        _tick();
        _tick();
        _tick(); // matured: 1 paid in full, 2 missed
        uint256 arrearsBefore = s.arrears();
        uint256 doneBefore = s.couponsDone();
        uint256 calls = hss.callCount();
        _revenue(50);
        uint256 reserveBefore = s.reserve();
        _tick(); // a duplicate or stale scheduled call
        assertEq(s.arrears(), arrearsBefore, "no phantom missed coupon");
        assertEq(s.couponsDone(), doneBefore);
        assertEq(s.reserve(), reserveBefore);
        assertEq(hss.callCount(), calls);
    }

    function test_pendingFeesShowWhatTheNextCallWillAbsorb() public {
        vm.prank(PAYER);
        s.fundExecution{value: 50}();
        assertEq(s.pendingFees(), 0);
        vm.deal(address(s), address(s).balance - 20);
        assertEq(s.pendingFees(), 20);
        vm.prank(PAYER);
        s.fundExecution{value: 0}();
        assertEq(s.pendingFees(), 0);
        assertEq(s.gasFund(), 30);
    }

    // ---- the operator ---------------------------------------------------------------------------------------------------

    function test_theOperatorWithdrawsWhatTheWaterfallLeftAndNothingTwice() public {
        _revenue(180);
        uint256 before = OPERATOR.balance;
        vm.prank(OPERATOR);
        assertEq(s.withdrawOperator(), 80);
        assertEq(OPERATOR.balance - before, 80);
        assertEq(s.operatorOwed(), 0);
        assertEq(s.totalToOperator(), 80);
        vm.prank(OPERATOR);
        vm.expectRevert(BondServicer.NothingOwed.selector);
        s.withdrawOperator();
    }

    /// A pending fee must come out of the operator's share, never out of the reserve's cash.
    function test_aPendingFeeReducesWhatTheOperatorTakesAndLeavesTheReserveWhole() public {
        _revenue(180); // reserve 100, operator 80
        vm.deal(address(s), address(s).balance - 30); // a 30 fee has left the balance, not yet booked
        uint256 before = OPERATOR.balance;
        vm.prank(OPERATOR);
        assertEq(s.withdrawOperator(), 50);
        assertEq(OPERATOR.balance - before, 50);
        assertEq(s.reserve(), 100);
        assertEq(address(s).balance, 100, "the reserve's cash is untouched");
    }

    function test_nobodyElseWithdrawsForTheOperator() public {
        _revenue(180);
        vm.expectRevert(BondServicer.NotOperator.selector);
        s.withdrawOperator();
    }

    function test_anOperatorThatReentersGetsNothingExtra() public {
        ReentrantOperator op = new ReentrantOperator();
        BondServicer t = new BondServicer(address(trust), EK, address(distributor), ISSUER, address(op), DUE, PERIOD, COUPONS);
        op.arm(address(t));
        vm.deal(address(t), 180);
        t.settleBatch(keccak256("r"), 180, hex"00");
        op.withdraw();
        assertEq(op.received(), 80);
        assertTrue(op.reentryReverted());
        assertEq(address(t).balance, 100);
    }

    // ---- after the last coupon ------------------------------------------------------------------------------------------

    function test_arrearsLeftAtMaturityCanStillBePaidFromTheReserve() public {
        _tick();
        _tick();
        _tick(); // all three missed, matured
        assertEq(s.arrears(), 300);
        assertTrue(s.sweep());
        _revenue(120); // sweep keeps everything senior
        assertEq(s.reserve(), 120);
        s.settleArrears();
        assertEq(s.arrears(), 180);
        assertTrue(s.sweep());
        _revenue(500);
        s.settleArrears();
        assertEq(s.arrears(), 0);
        assertFalse(s.sweep());
        assertEq(address(distributor).balance, 300);
        assertEq(s.reserve(), 320);
    }

    function test_arrearsCannotBeSettledWhileCouponsRemain() public {
        _tick();
        vm.expectRevert(BondServicer.CouponsRemain.selector);
        s.settleArrears();
    }

    // ---- the issuer ---------------------------------------------------------------------------------------------------------

    function test_onlyTheIssuerSetsTheCouponAmount() public {
        vm.expectRevert(BondServicer.NotIssuer.selector);
        s.setCouponDue(5);
        vm.prank(ISSUER);
        s.setCouponDue(250);
        assertEq(s.couponDue(), 250);
        _revenue(300);
        assertEq(s.reserve(), 250);
    }

    function test_constructionRefusesZeroAddressesAndEmptySchedules() public {
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(0), EK, address(distributor), ISSUER, OPERATOR, DUE, PERIOD, COUPONS);
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(trust), EK, address(0), ISSUER, OPERATOR, DUE, PERIOD, COUPONS);
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(trust), EK, address(distributor), address(0), OPERATOR, DUE, PERIOD, COUPONS);
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(trust), EK, address(distributor), ISSUER, address(0), DUE, PERIOD, COUPONS);
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(trust), EK, address(distributor), ISSUER, OPERATOR, DUE, 0, COUPONS);
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(trust), EK, address(distributor), ISSUER, OPERATOR, DUE, PERIOD, 0);
    }

    // ---- fuzz ---------------------------------------------------------------------------------------------------------------

    /// For any revenue and reserve the tick never reverts, never pays more than due, and the books still add up.
    function testFuzz_theTickNeverRevertsAndNeverOverpays(uint96 revenue, uint96 topUp, uint96 fee) public {
        vm.deal(PAYER, uint256(revenue) + topUp + 1);
        if (topUp > 0) {
            vm.prank(PAYER);
            s.topUpReserve{value: topUp}();
        }
        if (revenue > 0) _revenue(revenue);
        uint256 bal = address(s).balance;
        uint256 burn = bound(fee, 0, bal);
        vm.deal(address(s), bal - burn);
        uint256 dueBefore = s.couponDue() + s.arrears();
        _tick();
        assertLe(address(distributor).balance, dueBefore);
        _bookFees();
        assertGe(address(s).balance, s.reserve() + s.operatorOwed() + s.gasFund(), "the books exceed the balance");
        assertEq(s.sweep(), s.arrears() > 0);
    }

    /// Whatever the order of revenue, the operator is only ever owed money that the reserve did not need.
    function testFuzz_theOperatorIsOnlyOwedWhatTheReserveDidNotNeed(uint64[6] memory batches) public {
        for (uint256 i; i < batches.length; i++) {
            uint256 a = bound(batches[i], 1, 1000);
            bool wasSweep = s.sweep();
            uint256 owedBefore = s.operatorOwed();
            _revenue(a);
            if (s.operatorOwed() > owedBefore) {
                assertFalse(wasSweep, "operator paid during a sweep");
                assertGe(s.reserve(), s.couponDue() + s.arrears(), "operator paid before the reserve was full");
            }
        }
    }
}
