// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {BondServicer} from "../contracts/BondServicer.sol";
import {FeeVault} from "../contracts/FeeVault.sol";
import {MockTrust, MockHss, ReentrantOperator, RejectsFunds} from "./doubles/Doubles.sol";
import {CouponDistributor} from "../../contracts/hedera/CouponDistributor.sol";
import {FakeBondCoupons, FakeControlList} from "../../contracts/test/CouponDistributorDoubles.sol";

/// Accounting tests for the servicer with the trust contract and the Schedule Service replaced by doubles
/// (see doubles/Doubles.sol for what that can and cannot prove). Money is tinybar-like integers.
contract BondServicerTest is Test {
    BondServicer s;
    MockTrust trust;
    MockHss hss;
    FeeVault vault;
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
    event SigningFailed(int64 rc, bool callOk);

    function setUp() public {
        trust = new MockTrust();
        vm.etch(HSS, address(new MockHss()).code);
        hss = MockHss(HSS);
        distributor = new CouponDistributor(address(new FakeBondCoupons()), address(new FakeControlList()), 1);
        vault = new FeeVault();
        s = new BondServicer(address(trust), EK, address(distributor), address(vault), ISSUER, OPERATOR, DUE, PERIOD, COUPONS);
        vault.bind(address(s));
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

    /// A servicer with its own vault, for tests that need a second one.
    function _servicer(address distributor_, address operator_) internal returns (BondServicer t, FeeVault v) {
        v = new FeeVault();
        t = new BondServicer(address(trust), EK, distributor_, address(v), ISSUER, operator_, DUE, PERIOD, COUPONS);
        v.bind(address(t));
    }

    /// The Schedule Service runs a scheduled call with the payer as the sender (measured on Hedera testnet).
    function _tick() internal {
        uint256 seq = s.scheduleSeq();
        vm.prank(address(vault));
        s.payCoupon(seq);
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

    // ---- topping up ----------------------------------------------------------------

    function test_aTopUpGoesToTheReserveAndIsCountedSeparatelyFromRevenue() public {
        vm.prank(PAYER);
        s.topUpReserve{value: 250}();
        assertEq(s.reserve(), 250);
        assertEq(s.totalToppedUp(), 250);
        assertEq(s.totalCredited(), 0);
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

    function test_onlyTheVaultMayRunTheTick() public {
        vm.expectRevert(BondServicer.NotScheduler.selector);
        s.payCoupon(0);
        vm.prank(OPERATOR);
        vm.expectRevert(BondServicer.NotScheduler.selector);
        s.payCoupon(0);
        vm.prank(ISSUER);
        vm.expectRevert(BondServicer.NotScheduler.selector);
        s.payCoupon(0);
        // the servicer itself is not the scheduler any more: the payer is
        vm.prank(address(s));
        vm.expectRevert(BondServicer.NotScheduler.selector);
        s.payCoupon(0);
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
        assertEq(c.data, abi.encodeCall(BondServicer.payCoupon, (uint256(1))), "the first schedule carries sequence 1");
        vm.warp(t0 + PERIOD);
        _tick();
        assertEq(hss.last().expiry, t0 + 2 * PERIOD);
        assertEq(hss.last().data, abi.encodeCall(BondServicer.payCoupon, (uint256(2))));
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
        (BondServicer t, FeeVault v) = _servicer(address(sink), OPERATOR);
        vm.deal(address(t), 100);
        t.settleBatch(keccak256("r"), 100, hex"00");
        assertEq(t.reserve(), 100);
        uint256 seq = t.scheduleSeq();
        vm.prank(address(v));
        t.payCoupon(seq);
        assertEq(t.reserve(), 100, "the money stays in the reserve");
        assertEq(t.arrears(), 100);
        assertTrue(t.sweep());
        assertEq(t.totalToDistributor(), 0);
    }

    // ---- scheduling fees are paid by the vault, never by this contract ---------------------------------------------------

    function test_theNextCallIsScheduledWithTheVaultAsPayer() public {
        _start();
        assertEq(hss.last().payer, address(vault));
        _tick();
        assertEq(hss.last().payer, address(vault));
        assertEq(hss.callCount(), 2);
    }

    function test_everyScheduleIsSignedByTheVaultInTheSameCall() public {
        _start();
        assertEq(hss.signedCount(), 1);
        assertEq(hss.signedSchedules(0), hss.scheduleAddress(1));
        assertEq(hss.signers(0), address(vault));
        _tick();
        assertEq(hss.signedCount(), 2);
        assertEq(hss.signedSchedules(1), hss.scheduleAddress(2), "the schedule the tick created is the one signed");
    }

    function test_aTickMovesOnlyTheCouponOutOfTheServicer() public {
        _revenue(250);
        uint256 before = address(s).balance;
        _tick();
        assertEq(before - address(s).balance, 100, "no fee, hold or refund touches this contract");
        assertEq(s.reserve() + s.operatorOwed(), address(s).balance);
        assertEq(s.unaccounted(), 0);
    }

    /// The failure the first design had: with fees taken from the servicer's balance a deposit could be netted against
    /// an unbooked fee and the rescue batch credited nothing. Fees are no longer in the balance, so cash that arrives
    /// between ticks is credited in full whatever the Schedule Service charged.
    function test_cashArrivingAfterATickIsCreditedInFull() public {
        _start();
        _tick(); // coupon missed, fee charged to the vault elsewhere
        assertEq(s.arrears(), 100);
        _cash(200);
        assertEq(s.unaccounted(), 200);
        assertEq(_settle(200), 200);
        assertEq(s.reserve(), 200, "the rescue goes to the reserve in full");
        assertEq(s.totalCredited(), 200);
    }

    function test_aSchedulerThatRefusesTheSignatureEndsTheChainButTheCouponIsStillPaid() public {
        _revenue(100);
        _start();
        hss.setSignRc(-2);
        vm.expectEmit(false, false, false, true);
        emit SigningFailed(-2, true);
        _tick();
        assertEq(address(distributor).balance, 100);
        assertFalse(s.running(), "an unsigned schedule never runs, so the chain is not running");
    }

    function test_aSigningCallThatRevertsDoesNotRevertTheTick() public {
        _revenue(100);
        _start();
        hss.setSignReverts(true);
        vm.expectEmit(false, false, false, true);
        emit SigningFailed(0, true);
        _tick();
        assertEq(address(distributor).balance, 100);
        assertFalse(s.running());
    }

    function test_aStartThatCannotBeSignedRevertsSoTheIssuerSeesIt() public {
        hss.setSignRc(-2);
        vm.prank(ISSUER);
        vm.expectRevert(abi.encodeWithSelector(BondServicer.SigningRefused.selector, int64(-2)));
        s.start(PERIOD);
        assertFalse(s.running());
    }

    function test_aKickAfterASigningFailureRestartsTheChain() public {
        _start();
        hss.setSignRc(-2);
        _tick();
        assertFalse(s.running());
        hss.setSignRc(0);
        vm.prank(PAYER);
        s.kick();
        assertTrue(s.running());
    }

    // ---- a chain that stalled (the vault ran dry: the scheduled call failed INSUFFICIENT_PAYER_BALANCE on testnet) ----

    function test_aChainWhoseFirstTickNeverRanCanBeKickedAfterTheGrace() public {
        _start();
        uint256 due = s.nextCouponAt();
        assertFalse(s.stalled());
        vm.warp(due + s.STALL_GRACE());
        assertFalse(s.stalled(), "exactly at the grace boundary the tick may still be on its way");
        vm.prank(PAYER);
        vm.expectRevert(BondServicer.AlreadyRunning.selector);
        s.kick();
        vm.warp(due + s.STALL_GRACE() + 1);
        assertTrue(s.stalled());
        uint256 calls = hss.callCount();
        vm.prank(PAYER);
        s.kick();
        assertEq(hss.callCount(), calls + 1);
        assertEq(hss.signedCount(), calls + 1, "the replacement is signed by the vault too");
        assertFalse(s.stalled(), "the replacement resets the clock");
        assertTrue(s.running());
    }

    function test_aTickIsStalledTwoMinutesAndOneSecondAfterItsDueSecond() public {
        _start();
        uint256 due = s.nextCouponAt();
        vm.warp(due + 120);
        assertFalse(s.stalled());
        vm.warp(due + 121);
        assertTrue(s.stalled());
    }

    function test_aKickedReplacementSupersedesTheStalledTick() public {
        _revenue(100);
        _start();
        uint256 stale = s.scheduleSeq();
        vm.warp(s.nextCouponAt() + s.STALL_GRACE() + 1);
        vm.prank(PAYER);
        s.kick();
        assertEq(s.scheduleSeq(), stale + 1);
        // the old schedule finally runs late: it must do nothing
        uint256 calls = hss.callCount();
        vm.prank(address(vault));
        s.payCoupon(stale);
        assertEq(s.couponsDone(), 0, "no coupon from a superseded schedule");
        assertEq(address(distributor).balance, 0);
        assertEq(hss.callCount(), calls, "and it schedules nothing");
        // the replacement is the one that pays
        vm.prank(address(vault));
        s.payCoupon(stale + 1);
        assertEq(s.couponsDone(), 1);
        assertEq(address(distributor).balance, 100);
    }

    function test_aTickWithTheWrongSequenceNeverReverts() public {
        _start();
        vm.prank(address(vault));
        s.payCoupon(99); // a future number
        assertEq(s.couponsDone(), 0);
        assertTrue(s.running());
    }

    function test_theSequenceAdvancesOnEveryScheduleAndNotOtherwise() public {
        assertEq(s.scheduleSeq(), 0);
        _start();
        assertEq(s.scheduleSeq(), 1);
        _tick();
        assertEq(s.scheduleSeq(), 2);
        _tick();
        assertEq(s.scheduleSeq(), 3);
        _tick(); // last coupon: nothing scheduled
        assertEq(s.scheduleSeq(), 3);
    }

    function test_aStalledChainOfAMaturedBondCannotBeKicked() public {
        _start();
        _tick();
        _tick();
        _tick();
        vm.warp(block.timestamp + 10 days);
        vm.expectRevert(BondServicer.AlreadyMatured.selector);
        s.kick();
        assertFalse(s.stalled(), "a matured bond is not a stalled chain");
    }

    function test_aKickThatTheScheduleServiceRefusesLeavesTheChainStalledSoItCanBeTriedAgain() public {
        _start();
        vm.warp(s.nextCouponAt() + s.STALL_GRACE() + 1);
        hss.setRc(-1);
        vm.prank(PAYER);
        vm.expectRevert(abi.encodeWithSelector(BondServicer.ScheduleRefused.selector, int64(-1)));
        s.kick();
        hss.setRc(0);
        vm.prank(PAYER);
        s.kick();
        assertTrue(s.running());
    }

    function test_theServicerHoldsNoFeeFundAnyMore() public {
        // sending cash to the servicer never creates a fee balance: every unit is either revenue or unattested cash
        _cash(70);
        assertEq(s.unaccounted(), 70);
        assertEq(s.reserve() + s.operatorOwed(), 0);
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

    function test_nobodyElseWithdrawsForTheOperator() public {
        _revenue(180);
        vm.expectRevert(BondServicer.NotOperator.selector);
        s.withdrawOperator();
    }

    function test_anOperatorThatReentersGetsNothingExtra() public {
        ReentrantOperator op = new ReentrantOperator();
        (BondServicer t,) = _servicer(address(distributor), address(op));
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

    /// Recorded limit, not a wanted behaviour: nothing after the last coupon moves the reserve except `settleArrears`, and
    /// the waterfall still fills the reserve toward `couponDue` for a coupon that will never come. On the matured first
    /// bond on testnet this left 1.09 HBAR in the reserve (read back 6 Dec 2026). The deployed contracts are immutable, so
    /// the README states it; a next version needs a release of the reserve to the operator once matured and paid.
    function test_reserveLeftAfterTheLastCouponCannotBeReleasedByAnyone() public {
        _revenue(100);
        _tick();
        _revenue(100);
        _tick();
        _revenue(100);
        _tick(); // matured, every coupon paid in full, no arrears
        assertEq(s.arrears(), 0);
        assertEq(s.reserve(), 0);
        _revenue(400); // more revenue after maturity still fills the reserve toward couponDue
        uint256 stuck = s.reserve();
        assertGt(stuck, 0, "reserve refilled for a coupon that never comes");
        s.settleArrears(); // nothing owed, so nothing moves
        assertEq(s.reserve(), stuck);
        vm.prank(OPERATOR);
        s.withdrawOperator();
        assertEq(s.reserve(), stuck, "the operator can only take operatorOwed, never the reserve");
        assertEq(address(s).balance, stuck + s.operatorOwed() + s.unaccounted());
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

    // One expected revert per test: with several `vm.expectRevert` + `new` pairs in one test, only the first was enforced
    // (found by mutation: removing the period, coupon-count and operator checks left the combined test green).
    function test_constructionRefusesZeroTrust() public {
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(0), EK, address(distributor), address(vault), ISSUER, OPERATOR, DUE, PERIOD, COUPONS);
    }

    function test_constructionRefusesZeroDistributor() public {
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(trust), EK, address(0), address(vault), ISSUER, OPERATOR, DUE, PERIOD, COUPONS);
    }

    function test_constructionRefusesZeroVault() public {
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(trust), EK, address(distributor), address(0), ISSUER, OPERATOR, DUE, PERIOD, COUPONS);
    }

    function test_constructionRefusesZeroIssuer() public {
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(trust), EK, address(distributor), address(vault), address(0), OPERATOR, DUE, PERIOD, COUPONS);
    }

    function test_constructionRefusesZeroOperator() public {
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(trust), EK, address(distributor), address(vault), ISSUER, address(0), DUE, PERIOD, COUPONS);
    }

    function test_constructionRefusesZeroPeriod() public {
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(trust), EK, address(distributor), address(vault), ISSUER, OPERATOR, DUE, 0, COUPONS);
    }

    function test_constructionRefusesZeroCoupons() public {
        vm.expectRevert(BondServicer.BadConfig.selector);
        new BondServicer(address(trust), EK, address(distributor), address(vault), ISSUER, OPERATOR, DUE, PERIOD, 0);
    }

    // ---- fuzz ---------------------------------------------------------------------------------------------------------------

    /// For any revenue and reserve the tick never reverts, never pays more than due, and the books are exact.
    function testFuzz_theTickNeverRevertsAndNeverOverpays(uint96 revenue, uint96 topUp, uint96 stray) public {
        vm.deal(PAYER, uint256(revenue) + topUp + stray + 1);
        if (topUp > 0) {
            vm.prank(PAYER);
            s.topUpReserve{value: topUp}();
        }
        if (revenue > 0) _revenue(revenue);
        if (stray > 0) _cash(stray);
        uint256 dueBefore = s.couponDue() + s.arrears();
        _tick();
        assertLe(address(distributor).balance, dueBefore);
        assertEq(address(s).balance, s.reserve() + s.operatorOwed() + s.unaccounted(), "the books are not exact");
        assertEq(s.unaccounted(), stray, "cash nobody attested is still all there");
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
