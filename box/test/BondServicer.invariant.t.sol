// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {BondServicer} from "../contracts/BondServicer.sol";
import {MockTrust, MockHss} from "./doubles/Doubles.sol";
import {CouponDistributor} from "../../contracts/hedera/CouponDistributor.sol";
import {FakeBondCoupons, FakeControlList} from "../../contracts/test/CouponDistributorDoubles.sol";

/// Drives the servicer with random sequences of cash, batches, ticks, fee burns, withdrawals and restarts.
contract ServicerHandler is Test {
    BondServicer public s;
    address public issuer;
    address public operator;
    address public payer = address(0xBEEF);

    uint256 public tickReverts;
    uint256 public ticks;
    uint256 public settles;
    bool public reserveFirstViolated;
    uint256 public totalFeesBurned;

    constructor(BondServicer s_, address issuer_, address operator_) {
        s = s_;
        issuer = issuer_;
        operator = operator_;
        vm.deal(payer, type(uint96).max);
    }

    function sendCash(uint256 amount) external {
        amount = bound(amount, 0, 1e9);
        vm.prank(payer);
        (bool ok,) = address(s).call{value: amount}("");
        require(ok);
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
    }

    function fundGas(uint256 amount) external {
        amount = bound(amount, 0, 1e8);
        vm.prank(payer);
        s.fundExecution{value: amount}();
    }

    function tick() external {
        ticks++;
        vm.prank(address(s));
        try s.payCoupon() {} catch {
            tickReverts++;
        }
    }

    function burnFee(uint256 amount) external {
        uint256 bal = address(s).balance;
        amount = bound(amount, 0, bal < 2e8 ? bal : 2e8);
        vm.deal(address(s), bal - amount);
        totalFeesBurned += amount;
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
        s = new BondServicer(address(trust), keccak256("chip"), address(distributor), issuer, operator, 100, 1 days, 5);
        h = new ServicerHandler(s, issuer, operator);
        targetContract(address(h));
    }

    /// Fees leave the balance without a call into the contract, so the books are reconciled lazily: after the
    /// next call they never promise more than the contract holds, and until then the gap is exactly pendingFees().
    function invariant_afterAReconcileTheBooksNeverExceedTheBalance() public {
        uint256 gap = s.pendingFees();
        assertEq(s.liabilities() > address(s).balance ? s.liabilities() - address(s).balance : 0, gap);
        vm.prank(address(0xBEEF));
        s.fundExecution{value: 0}();
        assertGe(address(s).balance, s.reserve() + s.operatorOwed() + s.gasFund());
        assertEq(s.pendingFees(), 0);
    }

    /// Money out can never exceed revenue credited plus top-ups.
    function invariant_moneyOutNeverExceedsMoneyIn() public view {
        assertLe(s.totalToDistributor() + s.totalToOperator(), s.totalCredited() + s.totalToppedUp());
    }

    /// Nothing is created: what is held and what was paid out never exceeds what came in (fees only reduce it).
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

    function invariant_couponsNeverExceedTheCount() public view {
        assertLe(s.couponsDone(), 5);
    }
}
