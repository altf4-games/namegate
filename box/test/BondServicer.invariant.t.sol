// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {BondServicer} from "../contracts/BondServicer.sol";
import {FeeVault} from "../contracts/FeeVault.sol";
import {MockTrust, MockHss} from "./doubles/Doubles.sol";
import {CouponDistributor} from "../../contracts/hedera/CouponDistributor.sol";
import {FakeBondCoupons, FakeControlList} from "../../contracts/test/CouponDistributorDoubles.sol";

/// Drives the servicer with random sequences of cash, batches, ticks, withdrawals, restarts and a failing
/// Schedule Service (refusing, reverting, or refusing the vault's signature).
contract ServicerHandler is Test {
    BondServicer public s;
    address public vault;
    address public issuer;
    address public operator;
    address public payer = address(0xBEEF);

    uint256 public tickReverts;
    uint256 public ticks;
    uint256 public settles;
    bool public reserveFirstViolated;
    /// Set if a tick carrying an old sequence number ever changed anything.
    bool public staleTickChangedState;
    /// Every unit the handler sent in (cash and top-ups), to compare with what the contract holds.
    uint256 public cashIn;

    constructor(BondServicer s_, address vault_, address issuer_, address operator_) {
        s = s_;
        vault = vault_;
        issuer = issuer_;
        operator = operator_;
        vm.deal(payer, type(uint96).max);
    }

    function sendCash(uint256 amount) external {
        amount = bound(amount, 0, 1e9);
        vm.prank(payer);
        (bool ok,) = address(s).call{value: amount}("");
        require(ok);
        cashIn += amount;
    }

    function settle(uint256 total, uint256 root) external {
        total = bound(total, 0, 2e9);
        bool wasSweep = s.sweep();
        uint256 owedBefore = s.operatorOwed();
        s.settleBatch(bytes32(root), total, hex"00");
        settles++;
        if (s.operatorOwed() > owedBefore) {
            if (wasSweep || s.reserve() < s.couponDue() + s.arrears()) reserveFirstViolated = true;
        }
    }

    function topUp(uint256 amount) external {
        amount = bound(amount, 0, 1e9);
        vm.prank(payer);
        s.topUpReserve{value: amount}();
        cashIn += amount;
    }

    function tick() external {
        ticks++;
        uint256 seq = s.scheduleSeq();
        vm.prank(vault);
        try s.payCoupon(seq) {} catch {
            tickReverts++;
        }
    }

    /// 0 = the Schedule Service works; 1 = it refuses to schedule; 2 = it reverts; 3 = it refuses the vault's signature;
    /// 4 = signing reverts.
    function serviceMode(uint8 mode) external {
        mode = uint8(bound(mode, 0, 4));
        MockHss hss = MockHss(address(0x16b));
        hss.setRc(mode == 1 ? int64(-1) : int64(0));
        hss.setReverts(mode == 2);
        hss.setSignRc(mode == 3 ? int64(-2) : int64(0));
        hss.setSignReverts(mode == 4);
    }

    /// A schedule that a kick replaced runs late: it must change nothing.
    function staleTick() external {
        uint256 seq = s.scheduleSeq();
        if (seq == 0) return;
        uint256 doneBefore = s.couponsDone();
        uint256 reserveBefore = s.reserve();
        uint256 arrearsBefore = s.arrears();
        uint256 callsSeq = s.scheduleSeq();
        vm.prank(vault);
        s.payCoupon(seq - 1);
        if (s.couponsDone() != doneBefore || s.reserve() != reserveBefore || s.arrears() != arrearsBefore || s.scheduleSeq() != callsSeq) {
            staleTickChangedState = true;
        }
    }

    /// Time passes, so chains stall and kicks replace them.
    function wait(uint256 secs) external {
        secs = bound(secs, 1, 3 days);
        vm.warp(vm.getBlockTimestamp() + secs);
    }

    function withdraw() external {
        vm.prank(operator);
        try s.withdrawOperator() {} catch {}
    }

    function kick() external {
        try s.kick() {} catch {}
    }

    function start(uint256 delay) external {
        delay = bound(delay, 1, 1 days);
        vm.prank(issuer);
        try s.start(delay) {} catch {}
    }

    function setDue(uint256 amount) external {
        amount = bound(amount, 0, 1e9);
        vm.prank(issuer);
        s.setCouponDue(amount);
    }

    function settleArrears() external {
        try s.settleArrears() {} catch {}
    }
}

contract BondServicerInvariantTest is Test {
    BondServicer s;
    ServicerHandler h;
    CouponDistributor distributor;

    function setUp() public {
        MockTrust trust = new MockTrust();
        vm.etch(address(0x16b), address(new MockHss()).code);
        distributor = new CouponDistributor(address(new FakeBondCoupons()), address(new FakeControlList()), 1);
        address issuer = address(0x155);
        address operator = address(0x0e8);
        FeeVault vault = new FeeVault();
        s = new BondServicer(address(trust), keccak256("chip"), address(distributor), address(vault), issuer, operator, 100, 1 days, 5);
        vault.bind(address(s));
        h = new ServicerHandler(s, address(vault), issuer, operator);
        targetContract(address(h));
    }

    /// No fee, hold or refund ever touches the servicer, so its balance is exactly what came in minus what went out.
    function invariant_theBalanceIsExactlyMoneyInMinusMoneyOut() public view {
        assertEq(address(s).balance, h.cashIn() - s.totalToDistributor() - s.totalToOperator());
    }

    /// Cash nobody attested is exactly what came in minus top-ups and credited revenue.
    function invariant_unattestedCashIsExactlyWhatNoBatchCredited() public view {
        assertEq(s.unaccounted(), h.cashIn() - s.totalToppedUp() - s.totalCredited());
    }

    function invariant_theBooksNeverExceedTheBalance() public view {
        assertGe(address(s).balance, s.reserve() + s.operatorOwed());
    }

    /// Money out can never exceed revenue credited plus top-ups.
    function invariant_moneyOutNeverExceedsMoneyIn() public view {
        assertLe(s.totalToDistributor() + s.totalToOperator(), s.totalCredited() + s.totalToppedUp());
    }

    /// Nothing is created: what is held and what was paid out never exceeds what came in .
    function invariant_nothingIsCreated() public view {
        assertLe(s.reserve() + s.operatorOwed() + s.totalToDistributor() + s.totalToOperator(), s.totalCredited() + s.totalToppedUp());
    }

    /// The distributor's balance is exactly what the servicer paid it.
    function invariant_theDistributorHoldsExactlyWhatWasPaid() public view {
        assertEq(address(distributor).balance, s.totalToDistributor());
    }

    function invariant_sweepIsOnExactlyWhileArrearsExist() public view {
        assertEq(s.sweep(), s.arrears() > 0);
    }

    function invariant_theCouponTickNeverReverts() public view {
        assertEq(h.tickReverts(), 0);
    }

    function invariant_theOperatorIsNeverOwedBeforeTheReserveIsFull() public view {
        assertFalse(h.reserveFirstViolated());
    }

    function invariant_aSupersededTickChangesNothing() public view {
        assertFalse(h.staleTickChangedState());
    }

    function invariant_couponsNeverExceedTheCount() public view {
        assertLe(s.couponsDone(), 5);
    }
}
