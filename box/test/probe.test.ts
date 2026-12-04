import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeErrorResult, encodeFunctionData } from "viem";
import { auctionAbi, auctionErrorsAbi, hookAbi } from "../src/auction.js";
// @ts-expect-error plain JS module shared with the page
import { bidCallData, priceToQ96, q96ToPerToken, decodeRevert, revertDataOf, probeBid } from "../dashboard/probe.js";

const Q96 = 1n << 96n;
const TICK = Q96 / 10n;
const OWNER = "0x824770AF596121642DB2CAaE4949e731C9f63245";
const wrapped = (name: string, args: readonly unknown[]) =>
  encodeErrorResult({ abi: auctionErrorsAbi, errorName: "ValidationHookCallFailed", args: [encodeErrorResult({ abi: hookAbi, errorName: name as never, args: args as never })] });

test("the bid calldata is exactly what an ABI library encodes for submitBid with empty hook data", () => {
  const price = TICK * 250n;
  assert.equal(bidCallData(price, 123_456_789n, OWNER), encodeFunctionData({ abi: auctionAbi, functionName: "submitBid", args: [price, 123_456_789n, OWNER, "0x"] }));
});

test("a price per token becomes a Q96 price per raw unit on a tick, rounded down, and converts back", () => {
  const q = priceToQ96(25_000_000n, TICK); // 0.25 HBAR per token = 25 tinybar per raw unit
  assert.equal(q % TICK, 0n);
  assert.ok(q <= (25_000_000n * Q96) / 1_000_000n);
  assert.equal(q96ToPerToken(q), 25_000_000n);
  assert.equal(priceToQ96(25_000_001n, TICK), q, "a price between ticks rounds down to the tick below");
});

test("hook reasons are unwrapped from the auction's ValidationHookCallFailed, with their numbers and addresses", () => {
  assert.deepEqual(decodeRevert(wrapped("AboveRevenueLimit", [600n, 558n])), { name: "AboveRevenueLimit", args: [600n, 558n], viaHook: true });
  assert.deepEqual(decodeRevert(wrapped("PriceAboveMandate", [5n, 4n])), { name: "PriceAboveMandate", args: [5n, 4n], viaHook: true });
  assert.deepEqual(decodeRevert(wrapped("NotEligible", [OWNER])), { name: "NotEligible", args: [OWNER.toLowerCase()], viaHook: true });
});

test("the auction's own reasons are named, and unknown or empty data says so", () => {
  assert.deepEqual(decodeRevert(encodeErrorResult({ abi: auctionErrorsAbi, errorName: "BidMustBeAboveClearingPrice" })), { name: "BidMustBeAboveClearingPrice", args: [], viaHook: false });
  assert.equal(decodeRevert("0xdeadbeef").name, "unknown error 0xdeadbeef");
  assert.equal(decodeRevert("0x").name, "no reason given");
});

test("revert data is found in the mirror node's error body", () => {
  assert.equal(revertDataOf({ _status: { messages: [{ message: "CONTRACT_REVERT_EXECUTED", detail: "", data: "0xabcd" }] } }), "0xabcd");
  assert.equal(revertDataOf({ _status: { messages: [{ message: "x", detail: "0x1234" }] } }), "0x1234");
  assert.equal(revertDataOf({}), null);
});

test("probeBid sends a simulated call from the agent with the amount as value, and reports acceptance or the decoded reason", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const reply = (status: number, body: unknown) => async (_url: string, init: { body: string }) => { sent.push(JSON.parse(init.body)); return { ok: status === 200, status, json: async () => body }; };
  const ok = await probeBid(reply(200, { result: "0x" + "0".repeat(63) + "7" }), "https://m", { auction: "0xA", from: OWNER, priceQ96: TICK * 20n, amountTinybar: 5_000_000n });
  assert.equal(ok.accepted, true);
  assert.deepEqual([sent[0].from, sent[0].to, sent[0].value, sent[0].estimate], [OWNER, "0xA", 5_000_000, false]);
  const no = await probeBid(reply(400, { _status: { messages: [{ message: "CONTRACT_REVERT_EXECUTED", data: wrapped("AboveRevenueLimit", [9n, 8n]) }] } }), "https://m", { auction: "0xA", from: OWNER, priceQ96: TICK * 20n, amountTinybar: 1n });
  assert.equal(no.accepted, false);
  assert.deepEqual(no.reason, { name: "AboveRevenueLimit", args: [9n, 8n], viaHook: true });
});
