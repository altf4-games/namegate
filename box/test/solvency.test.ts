import { test } from "node:test";
import assert from "node:assert/strict";
import { rescueDiscount, discounted, sampledState, MAX_DISCOUNT_BPS, type SolvencyState } from "../service/solvency.js";

const base: SolvencyState = { running: true, reserve: 0n, target: 100n, nextCouponAt: 1_000n, period: 1_000n, nowS: 1_000n };
const at = (o: Partial<SolvencyState>) => rescueDiscount({ ...base, ...o });

test("no discount when no coupon chain runs, even with an empty reserve and a due coupon", () => {
  const r = at({ running: false });
  assert.equal(r.discountBps, 0n);
  assert.equal(r.why, "no coupon chain running");
});

test("no discount when the reserve covers the target, however close the coupon", () => {
  assert.equal(at({ reserve: 100n }).discountBps, 0n);
  assert.equal(at({ reserve: 500n }).discountBps, 0n);
  assert.equal(at({ reserve: 100n }).shortfall, 0n);
  assert.equal(at({ reserve: 100n }).why, "reserve covers the next coupon");
  assert.equal(at({ target: 0n }).why, "reserve covers the next coupon");
});

test("empty reserve and the coupon due now gives the maximum discount", () => {
  const r = at({});
  assert.equal(r.discountBps, MAX_DISCOUNT_BPS);
  assert.equal(r.shortfall, 100n);
  assert.equal(r.why, "reserve short");
});

test("a full period before the coupon there is no discount, whatever is missing", () => {
  assert.equal(at({ nowS: 0n }).discountBps, 0n);
  assert.equal(at({ nowS: -5000n }).discountBps, 0n);
});

test("the discount grows as the coupon nears and as more is missing, in 10% steps rounded down", () => {
  // half the period left, everything missing: 7000 x 1.0 x 0.5 = 3500 -> 3000
  assert.equal(at({ nowS: 500n }).discountBps, 3_000n);
  // coupon due, half missing: 7000 x 0.5 = 3500 -> 3000
  assert.equal(at({ reserve: 50n }).discountBps, 3_000n);
  // coupon due, a tenth missing: 700
  assert.equal(at({ reserve: 90n }).discountBps, 0n);
  // coupon due, a fifth missing: 1400 -> 1000
  assert.equal(at({ reserve: 80n }).discountBps, 1_000n);
  const lo = at({ nowS: 800n, reserve: 50n }).discountBps; // 7000 x 0.5 x 0.8 = 2800 -> 2000
  assert.equal(lo, 2_000n);
});

test("an overdue coupon counts as due, not beyond", () => {
  assert.equal(at({ nowS: 5_000n }).discountBps, MAX_DISCOUNT_BPS);
  assert.equal(at({ nowS: 5_000n }).secondsLeft, -4_000n);
});

test("arrears raise the target and so the discount", () => {
  // target 200 (coupon 100 + arrears 100), reserve 100: half missing
  assert.equal(at({ target: 200n, reserve: 100n }).discountBps, 3_000n);
});

test("zero target or period never divides by zero", () => {
  assert.equal(at({ target: 0n }).discountBps, 0n);
  assert.equal(at({ period: 0n }).discountBps, 0n);
});

test("the discounted price rounds down and a zero discount leaves the price alone", () => {
  assert.equal(discounted(1_000_000n, 0n), 1_000_000n);
  assert.equal(discounted(1_000_000n, 7_000n), 300_000n);
  assert.equal(discounted(1_000_001n, 3_000n), 700_000n);
});

test("the state is read once per clock-aligned bucket and every quote in it agrees", async () => {
  let reads = 0;
  let clock = 1_000_000 * 60; // ms, start of a bucket
  const read = async () => ({ running: true, reserve: BigInt(++reads), target: 100n, nextCouponAt: 5_000n, period: 1_000n });
  const get = sampledState(read, { nowMs: () => clock });
  const a = await get();
  clock += 30_000;
  const b = await get();
  assert.equal(reads, 1);
  assert.equal(a, b);
  clock += 31_000; // next bucket
  const c = await get();
  assert.equal(reads, 2);
  assert.equal(c!.reserve, 2n);
  assert.equal(c!.nowS % 60n, 0n, "time is the bucket start, so quotes in a bucket agree");
});

test("a failed read keeps the last state and logs; with none yet it returns undefined", async () => {
  const logs: string[] = [];
  let fail = true;
  let clock = 60_000;
  const get = sampledState(async () => { if (fail) throw new Error("rpc down"); return { running: true, reserve: 1n, target: 2n, nextCouponAt: 9n, period: 10n }; }, { nowMs: () => clock, log: (l) => logs.push(l) });
  assert.equal(await get(), undefined);
  assert.match(logs[0], /rpc down/);
  fail = false;
  clock += 61_000;
  assert.equal((await get())!.reserve, 1n);
  fail = true;
  clock += 61_000;
  assert.equal((await get())!.reserve, 1n, "stale state is kept, not dropped");
});
