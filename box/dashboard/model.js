// What the dashboard knows and how it reads it. No DOM in this file: the page imports it and the tests run it under node.
// Everything comes from public places (the mirror node's REST API, which browsers may call) and not from the box, except the
// price the box quotes right now. A box that is down cannot report that it is down, so its status comes from its HCS topic.
import { SELECTORS } from "./selectors.js";

/** The two bonds the box has serviced, same chip. `second` is the live one; `first` ran its four coupons and matured. */
export const BONDS = {
  second: {
    servicer: "0xc88400a0b4b93f885b5b679be10c7e0baed00dc4",
    trust: "0x5794703aa6004f23cf86ff89004b0d73bc16896d",
    topic: "0.0.11740991",
    vault: "0x40a3755abaf628aa6a024d830fa138074fc48082",
  },
  first: {
    servicer: "0x1349632fef7db1070061e5d76c3d2bcff52ecef6",
    trust: "0x52fac6f5cff99321e62156c7242dee60f1e90297",
    topic: "0.0.11724077",
    vault: "0xf582414b85430cc37d14ee4c07c81bc9afb4c597",
  },
};

/** Which bond a page shows: `?bond=first` selects the matured one, anything else the live one. */
export const bondKey = (search) => (new URLSearchParams(search ?? "").get("bond") === "first" ? "first" : "second");

export const CONFIG = {
  mirror: "https://testnet.mirrornode.hedera.com",
  ...BONDS[bondKey(globalThis.location?.search)],
  bond: bondKey(globalThis.location?.search),
  ekHash: "0xa5e8aca1ee5dff1a0b1a0d482e68588fe92a8bc9b5a053c1db4ff26062ab97b9",
  /** The box's own account: it submits the chip-signed batches and posts to HCS. */
  boxAccount: "0.0.11718414",
  box: "https://dane-profound-arguably.ngrok-free.app",
  agents: [{ name: "box", id: 251 }, { name: "lendera", id: 250 }, { name: "lenderb", id: 249 }],
  registry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
  heartbeatS: 300,
  missedBeats: 2,
};

const hex32 = (h) => h.replace(/^0x/, "").padStart(64, "0");

/** Calldata for a getter with no argument or one bytes32 argument. */
export const callData = (name, bytes32) => SELECTORS[name] + (bytes32 ? hex32(bytes32) : "");

/** The first 32-byte word of an `eth_call` result as a bigint. */
export function word(result) {
  const h = String(result).replace(/^0x/, "");
  if (h.length < 64) throw new Error(`short result: ${result}`);
  return BigInt("0x" + h.slice(0, 64));
}

async function call(fetchFn, base, to, data) {
  const r = await fetchFn(`${base}/api/v1/contracts/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ block: "latest", to, data }) });
  if (!r.ok) throw new Error(`mirror contracts/call ${r.status}`);
  return word((await r.json()).result);
}

const NAMES = ["running", "reserve", "target", "couponDue", "arrears", "nextCouponAt", "couponsDone", "couponCount", "period", "stalled", "sweep", "totalCredited", "totalToDistributor", "totalToppedUp", "operatorOwed", "unaccounted"];

/** Reads the servicer's state and the chip's pledge from the chain. Throws if any read fails (the page then says so). */
export async function readChain(fetchFn, cfg = CONFIG) {
  const vals = await Promise.all(NAMES.map((n) => call(fetchFn, cfg.mirror, cfg.servicer, callData(n))));
  const s = Object.fromEntries(NAMES.map((n, i) => [n, vals[i]]));
  const [pledged, verifiedAt] = await Promise.all([
    call(fetchFn, cfg.mirror, cfg.trust, callData("pledgedTo", cfg.ekHash)),
    call(fetchFn, cfg.mirror, cfg.trust, callData("ekVerifiedAt", cfg.ekHash)),
  ]);
  return { ...s, running: s.running !== 0n, stalled: s.stalled !== 0n, sweep: s.sweep !== 0n, chipPledged: pledged !== 0n, chipVerifiedAt: Number(verifiedAt) };
}

/** Newest messages on the ledger topic, parsed. Messages that are not our JSON are skipped, not guessed at. */
export async function readTopic(fetchFn, cfg = CONFIG, limit = 100, pages = 5) {
  const out = [];
  let url = `${cfg.mirror}/api/v1/topics/${cfg.topic}/messages?order=desc&limit=${limit}`;
  for (let page = 0; page < pages && url; page++) {
    const r = await fetchFn(url);
    if (!r.ok) throw new Error(`mirror topic ${r.status}`);
    const j = await r.json();
    out.push(...parseMessages(j.messages ?? []));
    url = j.links?.next ? `${cfg.mirror}${j.links.next}` : null;
  }
  return out;
}

function parseMessages(messages) {
  const out = [];
  for (const m of messages) {
    const consensusS = Number(String(m.consensus_timestamp).split(".")[0]);
    let body = null;
    if (!m.chunk_info || m.chunk_info.total === 1) {
      try {
        const text = typeof atob === "function" ? new TextDecoder().decode(Uint8Array.from(atob(m.message), (c) => c.charCodeAt(0))) : Buffer.from(m.message, "base64").toString("utf8");
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    out.push({ consensusS, sequence: m.sequence_number, body });
  }
  return out;
}

/** Same rule as box/src/presence.ts (a test holds the two together). */
export function presenceFrom(consensusS, nowS, cfg = CONFIG) {
  if (consensusS.length === 0) return { status: "never-seen" };
  const lastSeen = Math.max(...consensusS);
  const silentForS = nowS - lastSeen;
  if (silentForS > cfg.heartbeatS * cfg.missedBeats) return { status: "offline", lastSeen, silentForS };
  return { status: "online", lastSeen, silentForS };
}

export function verdictOf(c) {
  if (c.couponCount > 0n && c.couponsDone >= c.couponCount) return "MATURED";
  if (!c.running) return c.couponsDone === 0n ? "NOT STARTED" : "STOPPED";
  if (c.stalled) return "STALLED";
  if (c.sweep) return "SWEEP";
  return c.reserve >= c.target ? "COVERED" : "SHORT";
}

/** Everything the page draws, as plain numbers and strings. */
export function deriveView(chain, events, quote, nowS) {
  const verdict = verdictOf(chain);
  const presence = presenceFrom(events.map((e) => e.consensusS), nowS);
  const batches = events.filter((e) => e.body?.type === "batch").map((e) => ({ at: e.consensusS, nonce: e.body.nonce, receipts: e.body.receipts, totalTinybar: BigInt(e.body.totalTinybar) }));
  const revenue = events.filter((e) => e.body?.type === "revenue").map((e) => ({ at: e.consensusS, payer: String(e.body.payer), amountTinybar: BigInt(e.body.amountTinybar) }));
  const costs = events.filter((e) => e.body?.type === "cost").map((e) => ({ at: e.consensusS, counterparty: String(e.body.counterparty), amount: String(e.body.amount), asset: String(e.body.asset) }));
  const payers = new Set(revenue.map((r) => r.payer));
  // The newest heartbeat (events are newest first) carries what the box says about its own settling. A heartbeat from before
  // that field existed has the backlog only.
  const hb = events.find((e) => e.body?.type === "heartbeat");
  const settlement = hb ? { at: hb.consensusS, pendingReceipts: Number(hb.body.pendingReceipts ?? 0), failedAttempts: hb.body.settlement?.failedAttempts ?? null, lastError: hb.body.settlement?.lastError ?? null, lastSettledAtS: hb.body.settlement?.lastSettledAtS ?? null, submitterBalanceTinybar: hb.body.settlement?.submitterBalanceTinybar ?? null } : null;
  const secondsToCoupon = chain.running ? Number(chain.nextCouponAt) - nowS : null;
  const shortfall = chain.target > chain.reserve ? chain.target - chain.reserve : 0n;
  return { verdict, presence, batches, settlement, revenue, costs, distinctPayers: payers.size, secondsToCoupon, shortfall, quote: quote ?? null, chain };
}

// ---- formatting (IST only: the project shows every time in IST) -----------------------------------------------

/** 15:08:05 IST for a unix time in seconds. */
export function istTime(unixS) {
  const ist = new Date((unixS + 19_800) * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(ist.getUTCHours())}:${p(ist.getUTCMinutes())}:${p(ist.getUTCSeconds())} IST`;
}

/** Sat 5 Dec, 15:08 IST */
export function istStamp(unixS) {
  const ist = new Date((unixS + 19_800) * 1000);
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][ist.getUTCDay()];
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][ist.getUTCMonth()];
  const p = (n) => String(n).padStart(2, "0");
  return `${day} ${ist.getUTCDate()} ${mon}, ${p(ist.getUTCHours())}:${p(ist.getUTCMinutes())} IST`;
}

/** 754 -> "12:34"; 3725 -> "1:02:05"; negative values print with a minus. */
export function clock(totalS) {
  const neg = totalS < 0;
  const s = Math.abs(Math.floor(totalS));
  const p = (n) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const body = h > 0 ? `${h}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}` : `${p(Math.floor(s / 60))}:${p(s % 60)}`;
  return (neg ? "-" : "") + body;
}

/** Tinybar as HBAR with a fixed number of decimals, truncated (never rounded up into money that is not there). */
export function hbar(tinybar, dp = 4) {
  const neg = tinybar < 0n;
  const t = neg ? -tinybar : tinybar;
  const whole = t / 100_000_000n;
  const frac = (t % 100_000_000n).toString().padStart(8, "0").slice(0, dp);
  return `${neg ? "-" : ""}${whole}${dp > 0 ? "." + frac : ""}`;
}

/** 0.0.11726429 stays whole; a long hex is shortened in the middle. */
export const shortId = (s) => (s.length > 18 ? `${s.slice(0, 8)}…${s.slice(-6)}` : s);
