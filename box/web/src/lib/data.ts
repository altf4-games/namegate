// The data layer is the dashboard's tested plain-JS modules (box/dashboard/*Model.js, run by the node suite); this file only
// re-exports them for the app and adds the one thing that asks the box itself: its live price quote.
export { CONFIG, readChain, readTopic, deriveView, istTime, istStamp, clock, hbar, shortId } from "../../../dashboard/model.js";
export { readSchedule } from "../../../dashboard/scheduleModel.js";
export { AUCTION, readAuctionState, readAttempts, readMandate, reasonWords, readPriceHistory } from "../../../dashboard/auctionModel.js";
export { readCertificate } from "../../../dashboard/certModel.js";
export { readChipCalls, chainOf, STEPS } from "../../../dashboard/chipModel.js";
export { readMandates, readMandateRefusals, ENS, PAST_AUCTIONS } from "../../../dashboard/mandateModel.js";
export { probeBid, priceToQ96 } from "../../../dashboard/probe.js";
export { readFunds, fundWarnings } from "../../../dashboard/fundsModel.js";
export { replayTopic, preload, decodeFacts } from "../../../dashboard/replay.js";
import { CONFIG } from "../../../dashboard/model.js";

/** The trust contract I used for the on-chain attack attempts (same chip); the live bond's chip is on CONFIG.trust. */
export const DEMO_TRUST = "0x71e3482f5c5e9dab95168cbbcf7fbfeb69e14fcf";
export const FEE_VAULT_NOTE = "a separate fee vault contract pays for running each scheduled call";

export const LENDERS = [
  { name: "lendera", account: "0.0.11723154", topic: "0.0.11726893", ens: "lendera.namegate.eth", id: 250, evm: "0x824770af596121642db2caae4949e731c9f63245" },
  { name: "lenderb", account: "0.0.11723166", topic: "0.0.11726928", ens: "lenderb.namegate.eth", id: 249, evm: "0x60b2b92b2bb0a74893581ca3917547110d9efb0f" },
] as const;

export type Quote = { payment: { amountTinybar: string; payTo?: string }; rescue?: { discountBps: string | number; fullPriceTinybar: string } | null; priceBasis?: string } | null;

/** The box's own /info. On the box's own address the page asks itself; elsewhere it asks the public tunnel. */
export async function readQuote(): Promise<Quote> {
  const base = location.hostname.endsWith("ngrok-free.app") ? "" : CONFIG.box;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(`${base}/info`, { cache: "no-store", headers: { "ngrok-skip-browser-warning": "1" }, signal: ctl.signal });
    return r.ok ? ((await r.json()) as Quote) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export const big = (x: unknown): bigint => (typeof x === "bigint" ? x : BigInt(String(x ?? 0)));
