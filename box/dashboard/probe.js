// "Try a bid": asks the real auction what it would do with a bid, without a key and without money. The mirror node simulates
// `submitBid` from the agent's own address (an eth_call), so the answer comes from the unmodified Uniswap CCA and its
// validation hook: accepted, or refused with the hook's or the auction's own reason. Nothing is sent to the chain.
// No DOM here: the page imports it and the tests run it under node.
import { SELECTORS, ERRORS } from "./selectors.js";

const Q96 = 1n << 96n;
const word = (v) => BigInt(v).toString(16).padStart(64, "0");
const addr = (a) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");

/** Calldata for submitBid(maxPrice, amount, owner, hookData = empty). */
export function bidCallData(priceQ96, amountTinybar, owner) {
  // head: price, amount, owner, offset of the bytes (4 words = 0x80); tail: length 0
  return SELECTORS.submitBid + word(priceQ96) + word(amountTinybar) + addr(owner) + word(128) + word(0);
}

/** Tinybar per whole token to the auction's Q96 price per raw unit, rounded DOWN to a tick (the auction rejects anything else). */
export function priceToQ96(tinybarPerToken, tickQ96, tokenUnit = 1_000_000n) {
  const exact = (BigInt(tinybarPerToken) * Q96) / BigInt(tokenUnit);
  return (exact / BigInt(tickQ96)) * BigInt(tickQ96);
}

/** The Q96 price per raw unit back to tinybar per whole token (rounded to the nearest). */
export const q96ToPerToken = (q, tokenUnit = 1_000_000n) => (BigInt(q) * BigInt(tokenUnit) + Q96 / 2n) / Q96;

function decodeArgs(sig, hex) {
  const types = sig.slice(sig.indexOf("(") + 1, -1).split(",").filter(Boolean);
  return types.map((t, i) => {
    const w = hex.slice(i * 64, i * 64 + 64);
    if (w.length < 64) return null;
    return t === "address" ? "0x" + w.slice(24) : BigInt("0x" + w);
  });
}

/** Names a revert: the auction's own error, or the hook's error unwrapped from ValidationHookCallFailed(bytes). */
export function decodeRevert(data) {
  const h = String(data || "").replace(/^0x/, "").toLowerCase();
  if (h.length < 8) return { name: "no reason given", args: [], viaHook: false };
  const sig = ERRORS["0x" + h.slice(0, 8)];
  if (!sig) return { name: `unknown error 0x${h.slice(0, 8)}`, args: [], viaHook: false };
  if (sig === "ValidationHookCallFailed(bytes)") {
    const len = Number(BigInt("0x" + h.slice(8 + 64, 8 + 128)));
    const inner = h.slice(8 + 128, 8 + 128 + len * 2);
    return { ...decodeRevert(inner), viaHook: true };
  }
  return { name: sig.slice(0, sig.indexOf("(")), args: decodeArgs(sig, h.slice(8)), viaHook: false };
}

/** The revert data in a mirror node error body, wherever it puts it. */
export function revertDataOf(body) {
  const m = body?._status?.messages?.[0];
  return m?.data || (typeof m?.detail === "string" && /^0x[0-9a-f]+$/i.test(m.detail) ? m.detail : null);
}

/**
 * Simulates the bid. `valueUnit` says what the mirror node's `value` field is measured in: it is tinybar for this API
 * (checked live, see the notes), so the amount is sent as is.
 */
export async function probeBid(fetchFn, mirror, { auction, from, priceQ96, amountTinybar }) {
  const body = { block: "latest", estimate: false, from, to: auction, gas: 900000, value: Number(amountTinybar), data: bidCallData(priceQ96, amountTinybar, from) };
  const r = await fetchFn(`${mirror}/api/v1/contracts/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.ok) return { accepted: true, result: j.result };
  const data = revertDataOf(j);
  return { accepted: false, status: r.status, data, reason: data ? decodeRevert(data) : { name: j?._status?.messages?.[0]?.message ?? `HTTP ${r.status}`, args: [], viaHook: false } };
}
