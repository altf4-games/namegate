import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeErrorResult, encodeFunctionData } from "viem";
import { auctionAbi, auctionErrorsAbi, hookAbi } from "../src/auction.js";
// @ts-expect-error plain JS module shared with the page
import { attemptOf, readAttempts, nameOf, reasonWords, AUCTION } from "../dashboard/auctionModel.js";

const Q96 = 1n << 96n;
const lendera = AUCTION.bidders[0].evm;
const bid = (price: bigint, amount: bigint, owner: string) => encodeFunctionData({ abi: auctionAbi, functionName: "submitBid", args: [price, amount, owner as `0x${string}`, "0x"] });
const hookFail = (name: string, args: readonly unknown[]) => encodeErrorResult({ abi: auctionErrorsAbi, errorName: "ValidationHookCallFailed", args: [encodeErrorResult({ abi: hookAbi, errorName: name as never, args: args as never })] });

test("an accepted submitBid call becomes an attempt with the bidder's name, price per token and amount", () => {
  const a = attemptOf({ function_parameters: bid((Q96 / 10n) * 200n, 180_000_000n, lendera), error_message: null, hash: "0xh", timestamp: "1796404000.5", from: lendera });
  assert.deepEqual([a.ok, a.name, a.pricePerToken, a.amount, a.atS, a.reason], [true, "lendera", 20_000_000n, 180_000_000n, 1796404000, null]);
});

test("a refused call carries the hook's reason unwrapped", () => {
  const a = attemptOf({ function_parameters: bid(Q96 * 20n, 50_000_000n, AUCTION.bidders[1].evm), error_message: hookFail("AboveRevenueLimit", [600n, 558n]), hash: "0xh", timestamp: "1.0", from: AUCTION.bidders[1].evm });
  assert.equal(a.ok, false);
  assert.equal(a.name, "lenderb");
  assert.deepEqual(a.reason, { name: "AboveRevenueLimit", args: [600n, 558n], viaHook: true });
  assert.match(reasonWords(a.reason), /revenue limit.*600.*558/);
});

test("calls that are not bids are skipped, and unknown owners have no name", async () => {
  assert.equal(attemptOf({ function_parameters: "0x12345678", error_message: null }), null);
  const results = [
    { function_parameters: bid(Q96, 1n, "0x000000000000000000000000000000000000dEaD"), error_message: null, hash: "0x1", timestamp: "3.0" },
    { function_parameters: "0xabcdef01", error_message: null, hash: "0x2", timestamp: "2.0" },
  ];
  const list = await readAttempts(async () => ({ ok: true, json: async () => ({ results, links: { next: null } }) }));
  assert.equal(list.length, 1);
  assert.equal(list[0].name, null);
  assert.equal(nameOf("0x824770AF596121642DB2CAaE4949e731C9f63245"), "lendera");
});

test("every refusal the page can meet has plain words", () => {
  for (const n of ["AboveRevenueLimit", "PriceAboveMandate", "ExposureAboveMandate", "NotEligible", "NoMandate", "BidMustBeAboveClearingPrice", "AuctionNotStarted", "AuctionIsOver"]) assert.notEqual(reasonWords({ name: n, args: [1n, 2n] }), n);
});

// @ts-expect-error plain JS module shared with the page
import { priceHistoryOf, readPriceHistory } from "../dashboard/auctionModel.js";
import { encodeAbiParameters, toEventSelector } from "viem";

const cpTopic = toEventSelector("CheckpointUpdated(uint256,uint256,uint24)");
const bidTopic = toEventSelector("BidSubmitted(uint256,address,uint256,uint128)");
const cpLog = (block: bigint, priceQ96: bigint, mps: number, ts: string) => ({ topics: [cpTopic], data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }, { type: "uint24" }], [block, priceQ96, mps]), timestamp: ts, transaction_hash: `0xc${block}` });
const bidLog = (id: bigint, owner: string, priceQ96: bigint, amount: bigint, ts: string) => ({
  topics: [bidTopic, `0x${id.toString(16).padStart(64, "0")}`, `0x${owner.slice(2).toLowerCase().padStart(64, "0")}`],
  data: encodeAbiParameters([{ type: "uint256" }, { type: "uint128" }], [priceQ96, amount]),
  timestamp: ts,
  transaction_hash: `0xb${id}`,
});

test("checkpoints become a price history in tinybar per token, oldest first, with the share of supply released", () => {
  const h = priceHistoryOf([cpLog(20n, (Q96 / 10n) * 250n, 5_000_000, "200.1"), cpLog(10n, (Q96 / 10n) * 100n, 1_000_000, "100.9")], []);
  assert.deepEqual(h.checkpoints.map((c: any) => [c.atS, c.block, c.perToken, c.releasedPct]), [[100, 10n, 10_000_000n, 10], [200, 20n, 25_000_000n, 50]]);
});

test("accepted bids carry their bidder's name, price per token and amount", () => {
  const h = priceHistoryOf([], [bidLog(3n, lendera, (Q96 / 10n) * 260n, 30_000_000n, "150.0")]);
  assert.deepEqual(h.bids.map((b: any) => [b.id, b.name, b.perToken, b.amount, b.atS]), [[3n, "lendera", 26_000_000n, 30_000_000n, 150]]);
});

test("the reader asks for both event kinds inside a two-sided time window and follows pages", async () => {
  const urls: string[] = [];
  const fetchFn = async (url: string) => {
    urls.push(url);
    const isCp = url.includes(cpTopic);
    const first = !url.includes("page2");
    return { ok: true, json: async () => ({ logs: isCp ? (first ? [cpLog(1n, Q96, 0, "1.0")] : [cpLog(2n, Q96 * 2n, 0, "2.0")]) : [], links: { next: isCp && first ? `/api/v1/next?page2&topic0=${cpTopic}` : null } }) };
  };
  const h = await readPriceHistory(fetchFn);
  assert.equal(h.checkpoints.length, 2);
  assert.ok(urls.every((u) => u.startsWith(AUCTION.mirror)));
  assert.ok(urls.filter((u) => u.includes("/results/logs")).every((u) => /timestamp=gte:\d+/.test(u) && /timestamp=lte:\d+/.test(u)));
  assert.ok(urls.some((u) => u.includes(bidTopic)));
});
