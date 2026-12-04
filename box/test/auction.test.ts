import { test } from "node:test";
import assert from "node:assert/strict";
import { evenSteps, TOTAL_MPS } from "../src/auction.js";

test("an even schedule packs mps then blocks and sums to the total", () => {
  const s = evenSteps(80n);
  assert.equal(s, "0x01e848" + "0000000050"); // 125,000 mps for 80 blocks
  const mps = BigInt("0x" + s.slice(2, 8));
  const blocks = BigInt("0x" + s.slice(8));
  assert.equal(mps * blocks, TOTAL_MPS);
});

test("70 blocks is refused: it sums to 9,999,990, which the CCA rejects (InvalidStepDataMps)", () => {
  assert.throws(() => evenSteps(70n), /does not divide/);
});

test("zero and negative block counts are refused", () => {
  assert.throws(() => evenSteps(0n), /does not divide/);
  assert.throws(() => evenSteps(-5n), /does not divide/);
});

test("every divisor of the total packs to exactly the total", () => {
  for (const b of [1n, 2n, 4n, 5n, 8n, 10n, 20n, 25n, 40n, 50n, 80n, 100n]) {
    const s = evenSteps(b);
    assert.equal(BigInt("0x" + s.slice(2, 8)) * BigInt("0x" + s.slice(8)), TOTAL_MPS);
  }
});

import { encodeErrorResult } from "viem";
import { decodeAuctionRevert, hookAbi, auctionErrorsAbi } from "../src/auction.js";

const wrapped = (errorName: string, args: readonly unknown[]) =>
  encodeErrorResult({ abi: auctionErrorsAbi, errorName: "ValidationHookCallFailed", args: [encodeErrorResult({ abi: hookAbi, errorName: errorName as never, args: args as never })] });

test("a hook rejection wrapped by the auction is named with its numbers: mandate price, exposure, and the revenue limit", () => {
  assert.equal(decodeAuctionRevert(wrapped("PriceAboveMandate", [5n, 4n])), "ValidationHookCallFailed → PriceAboveMandate(5, 4)");
  assert.equal(decodeAuctionRevert(wrapped("ExposureAboveMandate", [7n, 6n])), "ValidationHookCallFailed → ExposureAboveMandate(7, 6)");
  assert.equal(decodeAuctionRevert(wrapped("AboveRevenueLimit", [600n, 558n])), "ValidationHookCallFailed → AboveRevenueLimit(600, 558)");
});

test("the auction's own errors are named, and unknown data says so", () => {
  assert.equal(decodeAuctionRevert(encodeErrorResult({ abi: auctionErrorsAbi, errorName: "BidMustBeAboveClearingPrice" })), "BidMustBeAboveClearingPrice()");
  assert.match(decodeAuctionRevert("0xdeadbeef"), /unrecognised revert data 0xdeadbeef/);
});
