import { parseAbi } from "viem";

export const servicerAbi = parseAbi([
  "function trust() view returns (address)",
  "function ekHash() view returns (bytes32)",
  "function distributor() view returns (address)",
  "function vault() view returns (address)",
  "function issuer() view returns (address)",
  "function operator() view returns (address)",
  "function period() view returns (uint256)",
  "function couponCount() view returns (uint256)",
  "function couponDue() view returns (uint256)",
  "function reserve() view returns (uint256)",
  "function operatorOwed() view returns (uint256)",
  "function arrears() view returns (uint256)",
  "function sweep() view returns (bool)",
  "function running() view returns (bool)",
  "function couponsDone() view returns (uint256)",
  "function nextCouponAt() view returns (uint256)",
  "function totalCredited() view returns (uint256)",
  "function totalToppedUp() view returns (uint256)",
  "function totalToDistributor() view returns (uint256)",
  "function totalToOperator() view returns (uint256)",
  "function unaccounted() view returns (uint256)",
  "function target() view returns (uint256)",
  "function topUpReserve() payable",
  "function settleBatch(bytes32 root, uint256 total, bytes signature) returns (uint256 credited)",
  "function start(uint256 firstDelay)",
  "function kick()",
  "function payCoupon(uint256 seq)",
  "function scheduleSeq() view returns (uint256)",
  "function stalled() view returns (bool)",
  "function STALL_GRACE() view returns (uint256)",
  "function settleArrears()",
  "event ArrearsSettled(uint256 paid, uint256 remaining)",
  "function setCouponDue(uint256 amount)",
  "function withdrawOperator() returns (uint256 amount)",
  "event Received(address indexed from, uint256 amount)",
  "event BatchSettled(uint256 indexed nonce, bytes32 root, uint256 attested, uint256 credited, uint256 toReserve, uint256 toOperator)",
  "event CouponPaid(uint256 indexed index, uint256 due, uint256 paid, uint256 shortfall)",
  "event Scheduled(uint256 expiry)",
  "event ScheduleFailed(int64 rc, bool callOk)",
  "event SigningFailed(int64 rc, bool callOk)",
  "event Matured()",
  "event OperatorPaid(address indexed to, uint256 amount)",
  "error BadConfig()",
  "error NotIssuer()",
  "error NotOperator()",
  "error NotScheduler()",
  "error NothingOwed()",
  "error AlreadyRunning()",
  "error AlreadyMatured()",
  "error CouponsRemain()",
  "error ScheduleRefused(int64 rc)",
  "error SigningRefused(int64 rc)",
  "error TransferFailed()",
]);

/** The vault that pays the servicer's scheduling fees and signs its schedules. */
export const vaultAbi = parseAbi([
  "function owner() view returns (address)",
  "function servicer() view returns (address)",
  "function bind(address servicer)",
  "function authorize(address schedule) returns (int64 rc)",
  "function withdraw(address to, uint256 amount)",
  "event Authorized(address indexed schedule, int64 rc, bool callOk)",
  "event Bound(address indexed servicer)",
  "error NotOwner()",
  "error NotServicer()",
  "error AlreadyBound()",
]);

/** The servicer's address on Hedera testnet: set BOND_SERVICER_ADDRESS to the one printed by box:deploy-servicer. */
export const servicerAddress = (): `0x${string}` => {
  const a = process.env.BOND_SERVICER_ADDRESS;
  if (!a) throw new Error("Set BOND_SERVICER_ADDRESS to the servicer printed by box:deploy-servicer.");
  return a as `0x${string}`;
};
