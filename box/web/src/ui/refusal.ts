export const REFUSAL_SHORT: Record<string, string> = {
  AboveRevenueLimit: "REVENUE LIMIT",
  PriceAboveMandate: "PRICE CAP",
  ExposureAboveMandate: "EXPOSURE CAP",
  BidMustBeAboveClearingPrice: "BELOW CLEARING",
  NotEligible: "NOT ELIGIBLE",
  NoMandate: "NO MANDATE",
  SenderNotOwner: "NOT THE OWNER",
  TickPriceNotAtBoundary: "OFF TICK",
  AuctionIsOver: "AUCTION OVER",
  AuctionNotStarted: "NOT STARTED",
};
export const shortRefusal = (r: { name?: string } | null | undefined) => (r?.name ? REFUSAL_SHORT[r.name] ?? r.name.toUpperCase() : "REFUSED");
