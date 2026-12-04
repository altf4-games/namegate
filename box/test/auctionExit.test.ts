import { test } from "node:test";
import assert from "node:assert/strict";
import { exitPlan, type CheckpointPoint } from "../src/auction.js";

const cp = (block: number, p: number): CheckpointPoint => ({ block: BigInt(block), clearingPriceQ96: BigInt(p) });

test("a bid above the final clearing price is exited in full, whatever the checkpoints say", () => {
  assert.deepEqual(exitPlan([cp(10, 1), cp(20, 2)], { maxPrice: 5n, startBlock: 10n }, 2n), { kind: "full" });
});

test("a bid whose price equals the final clearing price is partial with outbid hint 0 and the last checkpoint below its price", () => {
  // prices 10 -> 20 -> 30 (final); bid at 30 started at block 10
  const r = exitPlan([cp(10, 10), cp(15, 20), cp(40, 30)], { maxPrice: 30n, startBlock: 10n }, 30n);
  assert.deepEqual(r, { kind: "partial", lastFullyFilledBlock: 15n, outbidBlock: 0n });
});

test("an outbid bid names the first checkpoint above its price", () => {
  const r = exitPlan([cp(10, 10), cp(15, 20), cp(25, 40), cp(30, 50)], { maxPrice: 30n, startBlock: 10n }, 50n);
  assert.deepEqual(r, { kind: "partial", lastFullyFilledBlock: 15n, outbidBlock: 25n });
});

test("checkpoints before the bid's start block are ignored, and unsorted input is sorted", () => {
  const r = exitPlan([cp(40, 30), cp(5, 1), cp(15, 20), cp(10, 10)], { maxPrice: 30n, startBlock: 12n }, 30n);
  assert.deepEqual(r, { kind: "partial", lastFullyFilledBlock: 15n, outbidBlock: 0n });
});

test("a checkpoint at the bid's price is not 'below' it", () => {
  const r = exitPlan([cp(10, 10), cp(15, 30), cp(20, 30)], { maxPrice: 30n, startBlock: 10n }, 30n);
  assert.equal(r.kind === "partial" && r.lastFullyFilledBlock, 10n);
});

test("an incomplete checkpoint history is an error, not a guess", () => {
  assert.throws(() => exitPlan([cp(40, 30)], { maxPrice: 30n, startBlock: 10n }, 30n), /incomplete/);
});

test("a checkpoint from before the bid existed cannot serve as the hint", () => {
  assert.throws(() => exitPlan([cp(5, 1), cp(40, 30)], { maxPrice: 30n, startBlock: 12n }, 30n), /incomplete/);
});

test("unsorted checkpoints give the same hints as sorted ones", () => {
  const sorted = [cp(10, 10), cp(15, 20), cp(40, 30)];
  const shuffled = [cp(15, 20), cp(40, 30), cp(10, 10)];
  assert.deepEqual(exitPlan(shuffled, { maxPrice: 30n, startBlock: 1n }, 30n), exitPlan(sorted, { maxPrice: 30n, startBlock: 1n }, 30n));
  assert.deepEqual(exitPlan(shuffled, { maxPrice: 30n, startBlock: 1n }, 30n), { kind: "partial", lastFullyFilledBlock: 15n, outbidBlock: 0n });
});

test("the outbid block is the first checkpoint strictly above the price, not one that merely equals it", () => {
  const r = exitPlan([cp(10, 10), cp(15, 20), cp(20, 30), cp(25, 40), cp(30, 50)], { maxPrice: 30n, startBlock: 10n }, 50n);
  assert.deepEqual(r, { kind: "partial", lastFullyFilledBlock: 15n, outbidBlock: 25n });
});
