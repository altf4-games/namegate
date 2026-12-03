// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ITpmTrust} from "./ITpmTrust.sol";
import {IFeeVault} from "./IFeeVault.sol";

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
///  5. HIP-1215 scheduling fees are paid by a separate `FeeVault` (the schedules name it as payer), never from this
///     balance. So the balance is exactly the books plus cash no batch has credited: a deposit can never be netted
///     against a fee, and a fee refund can never look like revenue.
///
/// Not covered: principal repayment, revenue paid in tokens other than the native coin, and whether the revenue
/// behind a batch is real (the chip proves which machine signed, not that the payers are independent).
contract BondServicer {
    address internal constant HSS = address(0x16b);
    /// Gas limit of each scheduled execution. Scheduling needs about 1.47M gas of headroom, and each tick
    /// schedules the next, so 2M (measured on Hedera testnet).
    uint256 internal constant SCHEDULE_GAS = 2_000_000;
    int64 internal constant SUCCESS = 22;
    /// How long past its due second a tick may be before the chain counts as stalled and `kick` may replace it.
    /// A scheduled call runs at its expiry second (measured), so a tick this late is not coming: on testnet a vault
    /// below the execution hold made the call fail INSUFFICIENT_PAYER_BALANCE and nothing woke the contract.
    uint256 public constant STALL_GRACE = 120;

    ITpmTrust public immutable trust;
    bytes32 public immutable ekHash;
    /// Pays the scheduling fees and signs each schedule. A scheduled call runs with the payer as `msg.sender`.
    address public immutable vault;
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
    uint256 public arrears;
    bool public sweep;

    bool public running;
    uint256 public couponsDone;
    uint256 public nextCouponAt;
    /// Numbers every schedule this contract creates. A tick carries its number and only the latest one counts, so a
    /// schedule that a `kick` replaced can never pay a second coupon if it runs late.
    uint256 public scheduleSeq;

    uint256 public totalCredited;
    uint256 public totalToppedUp;
    uint256 public totalToDistributor;
    uint256 public totalToOperator;

    event Received(address indexed from, uint256 amount);
    event ToppedUp(address indexed from, uint256 amount);
    event BatchSettled(uint256 indexed nonce, bytes32 root, uint256 attested, uint256 credited, uint256 toReserve, uint256 toOperator);
    event CouponPaid(uint256 indexed index, uint256 due, uint256 paid, uint256 shortfall);
    event Scheduled(uint256 expiry);
    event ScheduleFailed(int64 rc, bool callOk);
    event Matured();
    event SigningFailed(int64 rc, bool callOk);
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
    error SigningRefused(int64 rc);
    error TransferFailed();

    constructor(
        address trust_,
        bytes32 ekHash_,
        address distributor_,
        address vault_,
        address issuer_,
        address operator_,
        uint256 couponDue_,
        uint256 period_,
        uint256 couponCount_
    ) {
        if (trust_ == address(0) || distributor_ == address(0) || vault_ == address(0) || issuer_ == address(0) || operator_ == address(0)) revert BadConfig();
        if (period_ == 0 || couponCount_ == 0) revert BadConfig();
        trust = ITpmTrust(trust_);
        ekHash = ekHash_;
        distributor = distributor_;
        vault = vault_;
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
        return reserve + operatorOwed;
    }

    /// Cash held that no batch has credited yet. Exact: nothing but deposits and payouts moves this balance.
    function unaccounted() public view returns (uint256) {
        uint256 bal = address(this).balance;
        uint256 owed = liabilities();
        return bal > owed ? bal - owed : 0;
    }

    /// A tick is overdue by more than `STALL_GRACE` while the contract still believes the chain is running.
    function stalled() public view returns (bool) {
        return running && block.timestamp > nextCouponAt + STALL_GRACE;
    }

    /// What the reserve must hold for the next coupon to be paid in full.
    function target() public view returns (uint256) {
        return couponDue + arrears;
    }

    // ---- money in --------------------------------------------------------------------------------------------

    /// A guarantee top-up straight into the reserve (the issuer's backstop). Counted apart from revenue so
    /// lenders can see it and price it.
    function topUpReserve() external payable {
        reserve += msg.value;
        totalToppedUp += msg.value;
        emit ToppedUp(msg.sender, msg.value);
    }

    /// Submits the box's TPM-signed batch. `TpmTrust` verifies the signature and consumes the batch nonce; then
    /// the cash the batch accounts for (capped by the cash held) goes through the waterfall.
    function settleBatch(bytes32 root, uint256 total, bytes calldata signature) external returns (uint256 credited) {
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
    /// Service refuses to schedule or the vault cannot sign, so the issuer sees it.
    function start(uint256 firstDelay) external {
        if (msg.sender != issuer) revert NotIssuer();
        if (running) revert AlreadyRunning();
        if (couponsDone >= couponCount) revert AlreadyMatured();
        _scheduleOrRevert(firstDelay);
    }

    /// Restarts a chain that died: the Schedule Service refused, the vault could not sign, or a scheduled call
    /// never ran (a vault below the execution hold, which leaves `running` true: see `stalled`). Permissionless: it
    /// only ever schedules this contract's own tick, paid by the vault, and supersedes any older schedule. It
    /// reverts if the schedule or the signature is refused, so the caller sees why it did not restart.
    function kick() external {
        if (running && !stalled()) revert AlreadyRunning();
        if (couponsDone >= couponCount) revert AlreadyMatured();
        _scheduleOrRevert(period);
    }

    function _scheduleOrRevert(uint256 delay) internal {
        (int64 rc, int64 signRc) = _schedule(delay);
        if (rc != SUCCESS) revert ScheduleRefused(rc);
        if (signRc != SUCCESS) revert SigningRefused(signRc);
    }

    /// The scheduled tick. A scheduled call runs with its payer as sender, and the vault has no function that calls
    /// this, so only the Schedule Service can run it. It must never revert on a short reserve: see rule 4.
    function payCoupon(uint256 seq) external {
        if (msg.sender != vault) revert NotScheduler();
        // A schedule that a `kick` replaced does nothing, so it cannot pay a coupon twice or start a second chain.
        if (seq != scheduleSeq) return;
        // A duplicate or stale scheduled call after the last coupon must not record a coupon that does not exist.
        if (couponsDone >= couponCount) return;
        uint256 due = couponDue + arrears;
        uint256 pay = reserve < due ? reserve : due;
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
        amount = operatorOwed;
        if (amount == 0) revert NothingOwed();
        operatorOwed = 0;
        totalToOperator += amount;
        (bool ok,) = operator.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit OperatorPaid(operator, amount);
    }

    // ---- internals --------------------------------------------------------------------------------------------------------

    /// Schedules the next tick with the vault as payer and has the vault sign it in the same call. `running` is
    /// true only if both succeed: an unsigned schedule never executes (measured on Hedera testnet).
    function _schedule(uint256 delay) internal returns (int64 rc, int64 signRc) {
        uint256 at = block.timestamp + delay;
        uint256 seq = ++scheduleSeq;
        (bool callOk, bytes memory ret) = HSS.call(
            abi.encodeWithSignature(
                "scheduleCallWithPayer(address,address,uint256,uint256,uint64,bytes)",
                address(this),
                vault,
                at,
                SCHEDULE_GAS,
                uint64(0),
                abi.encodeCall(this.payCoupon, (seq))
            )
        );
        address schedule;
        if (callOk && ret.length >= 64) (rc, schedule) = abi.decode(ret, (int64, address));
        if (!callOk || rc != SUCCESS) {
            running = false;
            emit ScheduleFailed(rc, callOk);
            return (rc, 0);
        }

        bool signOk;
        (signOk, ret) = vault.call(abi.encodeCall(IFeeVault.authorize, (schedule)));
        if (signOk && ret.length >= 32) signRc = abi.decode(ret, (int64));
        if (!signOk || signRc != SUCCESS) {
            running = false;
            emit SigningFailed(signRc, signOk);
            return (rc, signRc);
        }
        running = true;
        nextCouponAt = at;
        emit Scheduled(at);
    }
}
