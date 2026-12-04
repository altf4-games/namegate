import { decodeErrorResult, parseAbi, type Hex } from "viem";

/** Uniswap's CCA factory, deployed unmodified on Hedera testnet during the smoke tests (2026-12-03). */
export const CCA_FACTORY_TESTNET = "0x0FcBBE9a054c87c571664DB26e488F3f78CfCeDE" as const;

export const Q96 = 1n << 96n;

export const factoryAbi = parseAbi([
  "function create(address token, uint256 amount, bytes configData, bytes32 salt) returns (address)",
  "event AuctionCreated(address indexed auction, address indexed token, uint256 amount, bytes configData)",
]);

export const auctionAbi = parseAbi([
  "function submitBid(uint256 maxPriceQ96, uint128 amount, address owner, bytes hookData) payable returns (uint256)",
  "function onTokensReceived()",
  "function checkpoint() returns ((uint256 clearingPrice, uint256 currencyRaisedAtClearingPriceQ96X7, uint256 cumulativeMpsPerPrice, uint24 cumulativeMps, uint64 prev, uint64 next))",
  "function exitBid(uint256 bidId)",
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
