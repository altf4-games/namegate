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
