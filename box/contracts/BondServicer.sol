// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ITpmTrust} from "./ITpmTrust.sol";

/// @title BondServicer
/// @notice The servicer of a machine's debt. It is the address a TPM chip is pledged to in `TpmTrust`, it takes in
/// the machine's cash, and it decides where each unit of attested revenue goes: the coupon reserve first, the
/// operator second. Coupons are paid by the contract itself through chained HIP-1215 scheduled calls.
///
/// The bond keeps its human issuer (`issuer`, the per-machine wrapper, like an SPV): this contract does not issue
/// anything, it services. All amounts are in the chain's native unit as seen inside the EVM (tinybars on Hedera).
///
/// Rules that carry the money:
///  1. Cash is not revenue. Only a batch the TPM signed (verified by `TpmTrust.settleBatch`) turns cash into
///     credited revenue, and never more than the cash actually held.
///  2. Credited revenue fills the coupon reserve up to what the next coupon needs (plus any arrears) before the
///     operator is owed a unit.
///  3. A coupon that cannot be paid in full pays what exists, records the shortfall as arrears and flips the
///     waterfall to a 100% senior cash sweep until a coupon is paid in full again.
///  4. The scheduled tick never reverts on a short reserve: a reverted scheduled call ends the chain and the
///     contract still pays, so shortfalls are handled by branching, not by failing.
///  5. HIP-1215 scheduling fees are paid from this contract's balance. They are absorbed from the execution fund
///     first, then from the operator's share, and only last from the reserve, so the books never exceed the balance.
///
/// Not covered: principal repayment, revenue paid in tokens other than the native coin, and whether the revenue
/// behind a batch is real (the chip proves which machine signed, not that the payers are independent).
contract BondServicer {
    address internal constant HSS = address(0x16b);
    /// Gas limit of each scheduled execution. `scheduleCall` needs about 1.47M gas of headroom, and each tick
    /// schedules the next, so 2M (measured on Hedera testnet).
    uint256 internal constant SCHEDULE_GAS = 2_000_000;
    int64 internal constant SUCCESS = 22;

    ITpmTrust public immutable trust;
    bytes32 public immutable ekHash;
    /// Where coupon money goes: NameGate's CouponDistributor, which pays each compliant holder their entitlement.
    address public immutable distributor;
    /// The human issuer (per-machine wrapper). Starts the chain and sets the coupon amount.
    address public immutable issuer;
    /// The machine's operator, owed whatever the reserve did not need.
    address public immutable operator;
    uint256 public immutable period;
    uint256 public immutable couponCount;

    uint256 public couponDue;

    uint256 public reserve;
    uint256 public operatorOwed;
    uint256 public gasFund;
    uint256 public arrears;
    bool public sweep;

    bool public running;
    uint256 public couponsDone;
    uint256 public nextCouponAt;

    uint256 public totalCredited;
    uint256 public totalToppedUp;
    uint256 public totalToDistributor;
    uint256 public totalToOperator;

    event Received(address indexed from, uint256 amount);
    event ToppedUp(address indexed from, uint256 amount);
    event ExecutionFunded(address indexed from, uint256 amount);
    event BatchSettled(uint256 indexed nonce, bytes32 root, uint256 attested, uint256 credited, uint256 toReserve, uint256 toOperator);
    event CouponPaid(uint256 indexed index, uint256 due, uint256 paid, uint256 shortfall);
    event Scheduled(uint256 expiry);
    event ScheduleFailed(int64 rc, bool callOk);
    event Matured();
    event FeesObserved(uint256 amount);
    event OperatorPaid(address indexed to, uint256 amount);
    event CouponDueSet(uint256 couponDue);
    event ArrearsSettled(uint256 paid, uint256 remaining);

    error BadConfig();
    error NotIssuer();
    error NotOperator();
    error NotScheduler();
    error NothingOwed();
    error AlreadyRunning();
    error AlreadyMatured();
    error CouponsRemain();
    error ScheduleRefused(int64 rc);
    error TransferFailed();

    constructor(
        address trust_,
        bytes32 ekHash_,
        address distributor_,
        address issuer_,
        address operator_,
        uint256 couponDue_,
        uint256 period_,
        uint256 couponCount_
    ) {
        if (trust_ == address(0) || distributor_ == address(0) || issuer_ == address(0) || operator_ == address(0)) revert BadConfig();
        if (period_ == 0 || couponCount_ == 0) revert BadConfig();
        trust = ITpmTrust(trust_);
        ekHash = ekHash_;
        distributor = distributor_;
        issuer = issuer_;
        operator = operator_;
        couponDue = couponDue_;
        period = period_;
        couponCount = couponCount_;
    }

    /// Anyone may pay the machine's cash here (x402 buyers do). Transfers that run no code (HTS or SDK crypto
    /// transfers) land the same way: the cash is found by comparing the balance with the books.
    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    // ---- views ----------------------------------------------------------------------------------------------

    function liabilities() public view returns (uint256) {
        return reserve + operatorOwed + gasFund;
    }

    /// Cash held that no batch has credited yet.
    function unaccounted() public view returns (uint256) {
        uint256 bal = address(this).balance;
        uint256 owed = liabilities();
        return bal > owed ? bal - owed : 0;
    }

    /// Fees that have left the balance but are not yet taken out of the books. The next call absorbs them (rule 5);
    /// until then `reserve` overstates what is really there by whatever of this reaches it.
    function pendingFees() public view returns (uint256) {
        uint256 owed = liabilities();
        uint256 bal = address(this).balance;
        return bal >= owed ? 0 : owed - bal;
    }

    /// What the reserve must hold for the next coupon to be paid in full.
    function target() public view returns (uint256) {
        return couponDue + arrears;
    }

    // ---- money in --------------------------------------------------------------------------------------------

    /// A guarantee top-up straight into the reserve (the issuer's backstop). Counted apart from revenue so
    /// lenders can see it and price it.
    function topUpReserve() external payable {
        _reconcile();
        reserve += msg.value;
        totalToppedUp += msg.value;
        emit ToppedUp(msg.sender, msg.value);
    }

    /// Funds the scheduling fees (about 1.9 HBAR per execution on Hedera testnet).
    function fundExecution() external payable {
        _reconcile();
        gasFund += msg.value;
        emit ExecutionFunded(msg.sender, msg.value);
    }

    /// Submits the box's TPM-signed batch. `TpmTrust` verifies the signature and consumes the batch nonce; then
    /// the cash the batch accounts for (capped by the cash held) goes through the waterfall.
    function settleBatch(bytes32 root, uint256 total, bytes calldata signature) external returns (uint256 credited) {
        _reconcile();
        uint256 nonce = trust.settleBatch(ekHash, root, total, signature);
        uint256 cash = unaccounted();
        credited = total < cash ? total : cash;
        totalCredited += credited;

        uint256 toReserve;
        if (sweep) {
            toReserve = credited;
        } else {
            uint256 need = target();
            toReserve = reserve >= need ? 0 : need - reserve;
            if (toReserve > credited) toReserve = credited;
        }
        reserve += toReserve;
        operatorOwed += credited - toReserve;
        emit BatchSettled(nonce, root, total, credited, toReserve, credited - toReserve);
    }

    // ---- coupons ---------------------------------------------------------------------------------------------------

    /// Starts the scheduled chain; the first tick runs `firstDelay` seconds from now. Reverts if the Schedule
    /// Service refuses so the issuer sees it.
    function start(uint256 firstDelay) external {
        if (msg.sender != issuer) revert NotIssuer();
        if (running) revert AlreadyRunning();
        if (couponsDone >= couponCount) revert AlreadyMatured();
        (int64 rc, bool ok) = _schedule(firstDelay);
        if (rc != SUCCESS) revert ScheduleRefused(ok ? rc : int64(0));
    }

    /// Restarts a chain that died (the Schedule Service refused or ran out of funds). Permissionless: it only
    /// ever schedules this contract's own tick and the fee comes out of the execution fund.
    function kick() external {
        if (running) revert AlreadyRunning();
        if (couponsDone >= couponCount) revert AlreadyMatured();
        _schedule(period);
    }

    /// The scheduled tick. Only the Schedule Service can run it (the call's sender is this contract, its payer).
    /// It must never revert on a short reserve: see rule 4.
    function payCoupon() external {
        if (msg.sender != address(this)) revert NotScheduler();
        // A duplicate or stale scheduled call after the last coupon must not record a coupon that does not exist.
        if (couponsDone >= couponCount) return;
        // No _reconcile() here. While a scheduled call runs, the Schedule Service holds gasLimit x gasPrice off this
        // balance and refunds the unused part afterwards (measured on Hedera testnet: about 334M held, 253M charged,
        // 81M refunded). Reconciling now would book the hold as a lost fee and the refund would then look like
        // unattributed cash that a batch could credit as revenue. The next ordinary call books the real fee.
        // The payout is capped by the balance actually held, so a hold larger than the execution fund and the
        // operator's share shortens the coupon instead of making the call fail.

        uint256 due = couponDue + arrears;
        uint256 pay = reserve < due ? reserve : due;
        if (pay > address(this).balance) pay = address(this).balance;
        uint256 index = couponsDone++;
        if (pay > 0) {
            reserve -= pay;
            (bool ok,) = distributor.call{value: pay}("");
            if (ok) {
                totalToDistributor += pay;
            } else {
                reserve += pay;
                pay = 0;
            }
        }
        uint256 shortfall = due - pay;
        arrears = shortfall;
        sweep = shortfall > 0;
        emit CouponPaid(index, due, pay, shortfall);

        if (couponsDone < couponCount) {
            _schedule(period);
        } else {
            running = false;
            emit Matured();
        }
    }

    /// After the last coupon, pays arrears from whatever the reserve holds. Anyone may call it.
    function settleArrears() external {
        if (couponsDone < couponCount) revert CouponsRemain();
        _reconcile();
        uint256 pay = reserve < arrears ? reserve : arrears;
        if (pay > 0) {
            reserve -= pay;
            (bool ok,) = distributor.call{value: pay}("");
            if (!ok) {
                reserve += pay;
                pay = 0;
            } else {
                totalToDistributor += pay;
            }
        }
        arrears -= pay;
        sweep = arrears > 0;
        emit ArrearsSettled(pay, arrears);
    }

    function setCouponDue(uint256 amount) external {
        if (msg.sender != issuer) revert NotIssuer();
        couponDue = amount;
        emit CouponDueSet(amount);
    }

    // ---- the operator --------------------------------------------------------------------------------------------------

    function withdrawOperator() external returns (uint256 amount) {
        if (msg.sender != operator) revert NotOperator();
        _reconcile();
        amount = operatorOwed;
        if (amount == 0) revert NothingOwed();
        operatorOwed = 0;
        totalToOperator += amount;
        (bool ok,) = operator.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit OperatorPaid(operator, amount);
    }

    // ---- internals --------------------------------------------------------------------------------------------------------

    /// Scheduling fees leave the balance without a call into this contract. Whenever the books exceed the balance,
    /// the difference is a fee: the execution fund absorbs it first, then the operator's share, the reserve last.
    function _reconcile() internal {
        uint256 owed = liabilities();
        uint256 bal = address(this).balance;
        if (bal >= owed) return;
        uint256 lost = owed - bal;
        emit FeesObserved(lost);
        uint256 t = lost < gasFund ? lost : gasFund;
        gasFund -= t;
        lost -= t;
        t = lost < operatorOwed ? lost : operatorOwed;
        operatorOwed -= t;
        lost -= t;
        reserve -= lost;
    }

    function _schedule(uint256 delay) internal returns (int64 rc, bool callOk) {
        uint256 at = block.timestamp + delay;
        bytes memory ret;
        (callOk, ret) = HSS.call(
            abi.encodeWithSignature(
                "scheduleCall(address,uint256,uint256,uint64,bytes)",
                address(this),
                at,
                SCHEDULE_GAS,
                uint64(0),
                abi.encodeCall(this.payCoupon, ())
            )
        );
        if (callOk && ret.length >= 64) (rc,) = abi.decode(ret, (int64, address));
        if (callOk && rc == SUCCESS) {
            running = true;
            nextCouponAt = at;
            emit Scheduled(at);
        } else {
            running = false;
            emit ScheduleFailed(rc, callOk);
        }
    }
}
