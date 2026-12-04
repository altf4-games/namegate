import { decodeErrorResult, parseAbi, type Hex } from "viem";

/** Uniswap's CCA factory, deployed unmodified on Hedera testnet during the smoke tests (2026-12-03). */
export const CCA_FACTORY_TESTNET = "0x0FcBBE9a054c87c571664DB26e488F3f78CfCeDE" as const;

export const Q96 = 1n << 96n;

/** The CCA's issuance schedule must sum to exactly this many "mps" (milli-basis points of the supply). */
export const TOTAL_MPS = 10_000_000n;

/**
 * Packed schedule releasing the supply evenly over `blocks` blocks: uint24 mps ‖ uint40 blocks. The CCA reverts with
 * InvalidStepDataMps unless mps × blocks equals TOTAL_MPS exactly, so a block count that does not divide it is refused
 * here instead of failing on chain (70 blocks did, on 2026-12-04: 9,999,990 against 10,000,000).
 */
export function evenSteps(blocks: bigint): `0x${string}` {
  if (blocks <= 0n || TOTAL_MPS % blocks !== 0n) throw new Error(`${blocks} blocks does not divide ${TOTAL_MPS} evenly; the CCA would reject the schedule`);
  const mps = TOTAL_MPS / blocks;
  return `0x${mps.toString(16).padStart(6, "0")}${blocks.toString(16).padStart(10, "0")}`;
}

export const factoryAbi = parseAbi([
  "function create(address token, uint256 amount, bytes configData, bytes32 salt) returns (address)",
  "event AuctionCreated(address indexed auction, address indexed token, uint256 amount, bytes configData)",
]);

export const auctionAbi = parseAbi([
  "function submitBid(uint256 maxPriceQ96, uint128 amount, address owner, bytes hookData) payable returns (uint256)",
  "function onTokensReceived()",
  "function checkpoint() returns ((uint256 clearingPrice, uint256 currencyRaisedAtClearingPriceQ96X7, uint256 cumulativeMpsPerPrice, uint24 cumulativeMps, uint64 prev, uint64 next))",
  "function exitBid(uint256 bidId)",
  "function exitPartiallyFilledBid(uint256 bidId, uint64 lastFullyFilledCheckpointBlock, uint64 outbidBlock)",
  "function bids(uint256 bidId) view returns ((uint64 startBlock, uint24 startCumulativeMps, uint64 exitedBlock, uint256 maxPrice, address owner, uint256 amountQ96, uint256 tokensFilled))",
  "function claimTokens(uint256 bidId)",
  "function sweepCurrency()",
  "function sweepUnsoldTokens()",
  "function clearingPrice() view returns (uint256)",
  "function currencyRaised() view returns (uint256)",
  "function isGraduated() view returns (bool)",
  "function startBlock() view returns (uint64)",
  "function endBlock() view returns (uint64)",
  "function claimBlock() view returns (uint64)",
  "function nextBidId() view returns (uint256)",
  "event CheckpointUpdated(uint256 blockNumber, uint256 clearingPriceQ96, uint24 cumulativeMps)",
  "event BidSubmitted(uint256 indexed id, address indexed owner, uint256 priceQ96, uint128 amount)",
  "event BidExited(uint256 indexed bidId, address indexed owner, uint256 tokensFilled, uint256 currencyRefunded)",
  "event TokensClaimed(uint256 indexed bidId, address indexed owner, uint256 tokensFilled)",
]);

export const hookAbi = parseAbi([
  "function bindAuction(address a)",
  "function spent(address) view returns (uint256)",
  "function auction() view returns (address)",
  "function tokenUnit() view returns (uint256)",
  "function priceCapQ96(uint256 capPerToken) view returns (uint256)",
  // RevenueBackedHook only:
  "function totalCommitted() view returns (uint256)",
  "function revenueLimit() view returns (uint256)",
  "function revenueMultipleBps() view returns (uint256)",
  "function revenue() view returns (address)",
  "error AboveRevenueLimit(uint256 totalCommitted, uint256 revenueLimit)",
  "error NotAuction(address caller)",
  "error SenderNotOwner(address sender, address owner)",
  "error NotEligible(address owner)",
  "error NoMandate(address owner)",
  "error PriceAboveMandate(uint256 maxPrice, uint256 cap)",
  "error ExposureAboveMandate(uint256 total, uint256 cap)",
]);

/** Errors the auction itself raises around a bid; the hook's reason arrives wrapped in ValidationHookCallFailed. */
export const auctionErrorsAbi = parseAbi([
  "error ValidationHookCallFailed(bytes reason)",
  "error BidMustBeAboveClearingPrice()",
  "error ERC20TransferFailed()",
  "error CannotExitBid()",
  "error TickPriceNotAtBoundary()",
  "error InvalidStepDataMps(uint256 actualMps, uint256 expectedMps)",
  "error AccountIsBlocked(address account)",
]);

/** Decodes revert data, unwrapping the CCA's ValidationHookCallFailed to name the hook's own error. */
export function decodeAuctionRevert(data: Hex): string {
  try {
    const outer = decodeErrorResult({ abi: auctionErrorsAbi, data });
    if (outer.errorName === "ValidationHookCallFailed") {
      const inner = decodeErrorResult({ abi: hookAbi, data: (outer.args as readonly [Hex])[0] });
      return `ValidationHookCallFailed → ${inner.errorName}(${(inner.args ?? []).join(", ")})`;
    }
    return `${outer.errorName}(${(outer.args ?? []).join(", ")})`;
  } catch {
    return `unrecognised revert data ${data}`;
  }
}

export interface CheckpointPoint {
  block: bigint;
  clearingPriceQ96: bigint;
}

export type ExitPlan = { kind: "full" } | { kind: "partial"; lastFullyFilledBlock: bigint; outbidBlock: bigint };

/**
 * How a bid is exited once the auction is over, from the checkpoints read off the `CheckpointUpdated` events (oldest first).
 * A bid above the final clearing price is filled in full by `exitBid`. A bid at or below it is partly filled or outbid and
 * needs `exitPartiallyFilledBid` with two block hints: the last checkpoint whose clearing price is below the bid's price
 * (at or after the bid's start block), and, if the bid was outbid before the end, the first checkpoint whose price is
 * above it (0 when the final clearing price equals the bid's price). Wrong hints revert, so these are exact, not estimates.
 */
export function exitPlan(checkpoints: CheckpointPoint[], bid: { maxPrice: bigint; startBlock: bigint }, finalClearingQ96: bigint): ExitPlan {
  if (bid.maxPrice > finalClearingQ96) return { kind: "full" };
  const cps = [...checkpoints].sort((a, b) => (a.block < b.block ? -1 : a.block > b.block ? 1 : 0));
  let lastBelow: CheckpointPoint | undefined;
  for (const c of cps) if (c.block >= bid.startBlock && c.clearingPriceQ96 < bid.maxPrice) lastBelow = c;
  if (!lastBelow) throw new Error("no checkpoint below the bid's price at or after its start block: the checkpoint history is incomplete");
  const outbid = cps.find((c) => c.block > lastBelow!.block && c.clearingPriceQ96 > bid.maxPrice);
  return { kind: "partial", lastFullyFilledBlock: lastBelow.block, outbidBlock: finalClearingQ96 === bid.maxPrice ? 0n : (outbid?.block ?? 0n) };
}
