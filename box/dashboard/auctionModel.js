// What the auction page reads, all from the mirror node: the auction's state, the hook's revenue limit, each bidder's mandate,
// and every attempt to bid, accepted or refused. A refused bid never becomes an event, but it is still a contract call the
// mirror node lists, with the revert data, so the page can show the bids that bounced and why. No DOM here.
import { SELECTORS, EVENTS } from "./selectors.js";
import { decodeRevert, q96ToPerToken } from "./probe.js";
import { succeeded } from "./certModel.js";

export const AUCTION = {
  mirror: "https://testnet.mirrornode.hedera.com",
  auction: "0x901F4748815Dd5ea1EFa824B31a2Ba4E5C65a212",
  hook: "0xecdf594c84548e3056d393b3ae035568715f99c5",
  mandateMirror: "0x8c7040cf43dc54f99885014bed3dc6e792adea4a",
  servicer: "0x1349632fef7db1070061e5d76c3d2bcff52ecef6",
  ensName: "boxbondstanding.namegate.eth",
  tokenUnit: 1_000_000n,
  bidders: [
    { name: "lendera", evm: "0x824770af596121642db2caae4949e731c9f63245", ens: "lendera.namegate.eth", kind: "AI lender agent" },
    { name: "lenderb", evm: "0x60b2b92b2bb0a74893581ca3917547110d9efb0f", ens: "lenderb.namegate.eth", kind: "AI lender agent" },
    { name: "rival", evm: "0x4f2f7f168624083e5426da21754d4aa0899383e3", ens: null, kind: "scripted bidder (mine), authorised by attestation" },
  ],
};

const hex = (s) => String(s ?? "").replace(/^0x/, "").toLowerCase();
const wordAt = (h, i) => BigInt("0x" + (h.slice(i * 64, i * 64 + 64) || "0"));
const pad = (a) => hex(a).padStart(64, "0");

export const nameOf = (evm, cfg = AUCTION) => cfg.bidders.find((b) => b.evm === "0x" + hex(evm).slice(-40))?.name ?? null;

async function call(fetchFn, cfg, to, data) {
  const r = await fetchFn(`${cfg.mirror}/api/v1/contracts/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ block: "latest", to, data }) });
  if (!r.ok) throw new Error(`mirror contracts/call ${r.status}`);
  return hex((await r.json()).result);
}

/** The auction's numbers and the hook's revenue limit, plus the newest block. */
export async function readAuctionState(fetchFn, cfg = AUCTION) {
  const a = ["clearingPrice", "floorPrice", "tickSpacing", "startBlock", "endBlock", "currencyRaised", "nextBidId"];
  const h = ["totalCommitted", "revenueLimit", "revenueMultipleBps"];
  const [av, hv, blk] = await Promise.all([
    Promise.all(a.map((n) => call(fetchFn, cfg, cfg.auction, SELECTORS[n]))),
    Promise.all(h.map((n) => call(fetchFn, cfg, cfg.hook, SELECTORS[n]))),
    fetchFn(`${cfg.mirror}/api/v1/blocks?limit=1&order=desc`).then((r) => r.json()),
  ]);
  const s = Object.fromEntries([...a.map((n, i) => [n, wordAt(av[i], 0)]), ...h.map((n, i) => [n, wordAt(hv[i], 0)])]);
  const currentBlock = BigInt(blk.blocks?.[0]?.number ?? 0);
  const room = s.revenueLimit > s.totalCommitted ? s.revenueLimit - s.totalCommitted : 0n;
  return {
    ...s,
    currentBlock,
    room,
    clearingPerToken: q96ToPerToken(s.clearingPrice, cfg.tokenUnit),
    floorPerToken: q96ToPerToken(s.floorPrice, cfg.tokenUnit),
    tickPerToken: q96ToPerToken(s.tickSpacing, cfg.tokenUnit),
    phase: currentBlock < s.startBlock ? "not started" : currentBlock > s.endBlock ? "ended" : "open",
  };
}

/** One bidder's mandate as the hook sees it, and what it has committed so far. */
export async function readMandate(fetchFn, evm, cfg = AUCTION) {
  const [m, spent] = await Promise.all([call(fetchFn, cfg, cfg.mandateMirror, SELECTORS.mandateOf + pad(evm)), call(fetchFn, cfg, cfg.hook, SELECTORS.spent + pad(evm))]);
  return { set: wordAt(m, 0) !== 0n, maxPricePerToken: wordAt(m, 1), maxExposure: wordAt(m, 2), spent: wordAt(spent, 0) };
}

/** Parses one mirror node contract result into a bid attempt, or null when it is not a submitBid call. */
export function attemptOf(r, cfg = AUCTION) {
  const p = hex(r.function_parameters);
  if (!p.startsWith(hex(SELECTORS.submitBid))) return null;
  const args = p.slice(8);
  const priceQ96 = wordAt(args, 0);
  const amount = wordAt(args, 1);
  const owner = "0x" + args.slice(2 * 64 + 24, 3 * 64);
  const ok = succeeded(r);
  const err = hex(r.error_message);
  return {
    hash: r.hash,
    atS: Number(String(r.timestamp).split(".")[0]),
    block: r.block_number ?? null,
    from: hex(r.from).padStart(40, "0"),
    owner,
    name: cfg.bidders.find((b) => b.evm === owner)?.name ?? null,
    priceQ96,
    pricePerToken: q96ToPerToken(priceQ96, cfg.tokenUnit),
    amount,
    ok,
    reason: ok ? null : /^[0-9a-f]+$/.test(err) && err.length >= 8 ? decodeRevert(err) : { name: String(r.error_message || "failed"), args: [], viaHook: false },
  };
}

/** Every bid attempt on the auction, newest first, following the mirror node's pages. */
export async function readAttempts(fetchFn, cfg = AUCTION, pages = 5) {
  const out = [];
  let url = `${cfg.mirror}/api/v1/contracts/${cfg.auction}/results?order=desc&limit=100`;
  for (let i = 0; i < pages && url; i++) {
    const r = await fetchFn(url);
    if (!r.ok) throw new Error(`mirror contract results ${r.status}`);
    const j = await r.json();
    for (const x of j.results ?? []) {
      const a = attemptOf(x, cfg);
      if (a) out.push(a);
    }
    url = j.links?.next ? `${cfg.mirror}${j.links.next}` : null;
  }
  return out;
}

/** Plain words for a refusal, for people who do not read Solidity errors. */
export function reasonWords(reason) {
  if (!reason) return "";
  const [x, y] = reason.args ?? [];
  switch (reason.name) {
    case "AboveRevenueLimit": return `over the box's revenue limit: this bid would bring the total to ${x}, and the chip-signed revenue allows ${y} (tinybar)`;
    case "PriceAboveMandate": return "over the price cap the agent's human wrote on its ENS name";
    case "ExposureAboveMandate": return `over the agent's exposure cap: its total would be ${x} tinybar, the cap is ${y}`;
    case "NotEligible": return "the bidder is not authorised to hold the bond";
    case "NoMandate": return "no mandate is set for this bidder";
    case "SenderNotOwner": return "the sender tried to bid for someone else";
    case "BidMustBeAboveClearingPrice": return "not above the clearing price, so the auction itself refuses it";
    case "TickPriceNotAtBoundary": return "the price is not on a tick";
    case "AuctionNotStarted": return "the auction has not started yet";
    case "AuctionIsOver": return "the auction is over";
    default: return reason.name;
  }
}

// ---- price history: the auction's own checkpoints, and the bids it took -------------------------------------------------
// The mirror node filters logs by topic only inside a timestamp range with both ends (at most a few days wide).
const HISTORY_SINCE_S = 1796300000; // before any of the project's auctions existed (Fri 4 Dec 2026, 13:43 IST)
const HISTORY_SPAN_S = 6 * 86_400;
const tsOf = (t) => Number(String(t).split(".")[0]);

/** CheckpointUpdated and BidSubmitted logs as plain numbers: tinybar per whole token, share of supply released, oldest first. */
export function priceHistoryOf(checkpointLogs, bidLogs, cfg = AUCTION) {
  const checkpoints = checkpointLogs.map((l) => {
    const h = hex(l.data);
    const mps = wordAt(h, 2);
    return { atS: tsOf(l.timestamp), block: wordAt(h, 0), priceQ96: wordAt(h, 1), perToken: q96ToPerToken(wordAt(h, 1), cfg.tokenUnit), releasedPct: Number(mps) / 100_000, tx: l.transaction_hash };
  }).sort((a, b) => a.atS - b.atS);
  const bids = bidLogs.map((l) => {
    const h = hex(l.data);
    const owner = "0x" + hex(l.topics?.[2]).slice(-40);
    return { id: BigInt("0x" + (hex(l.topics?.[1]) || "0")), owner, name: nameOf(owner, cfg), perToken: q96ToPerToken(wordAt(h, 0), cfg.tokenUnit), amount: wordAt(h, 1), atS: tsOf(l.timestamp), tx: l.transaction_hash };
  }).sort((a, b) => a.atS - b.atS);
  return { checkpoints, bids };
}

async function auctionLogs(fetchFn, cfg, topic0, pages = 5) {
  const out = [];
  let url = `${cfg.mirror}/api/v1/contracts/${cfg.auction}/results/logs?order=asc&limit=100&topic0=${topic0}&timestamp=gte:${HISTORY_SINCE_S}&timestamp=lte:${HISTORY_SINCE_S + HISTORY_SPAN_S}`;
  for (let i = 0; i < pages && url; i++) {
    const r = await fetchFn(url);
    if (!r.ok) throw new Error(`mirror logs ${r.status}`);
    const j = await r.json();
    out.push(...(j.logs ?? []));
    url = j.links?.next ? `${cfg.mirror}${j.links.next}` : null;
  }
  return out;
}

/** The clearing price at every checkpoint the auction recorded, and every bid it accepted. */
export async function readPriceHistory(fetchFn, cfg = AUCTION) {
  const [cps, bids] = await Promise.all([auctionLogs(fetchFn, cfg, EVENTS.CheckpointUpdated), auctionLogs(fetchFn, cfg, EVENTS.BidSubmitted)]);
  return priceHistoryOf(cps, bids, cfg);
}
