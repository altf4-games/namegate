import { test } from "node:test";
import assert from "node:assert/strict";
import { createPricer, type RateSource } from "../service/pricing.js";

function source(rates: Array<bigint | Error>) {
  const calls: bigint[] = [];
  let i = 0;
  const s: RateSource = {
    async tinycentsToTinybars(t) {
      calls.push(t);
      const r = rates[Math.min(i++, rates.length - 1)];
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return { s, calls };
}
const clock = () => {
  let t = 1_000_000;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
};

test("the price is the configured US cents converted by the exchange-rate contract", async () => {
  const { s, calls } = source([10_000_000n]);
  const p = createPricer({ tinycents: 5_000_000n, source: s, fallbackTinybar: 1n });
  const q = await p.quote();
  assert.deepEqual([q.tinybar, q.basis], [10_000_000n, "exchange-rate"]);
  assert.deepEqual(calls, [5_000_000n]);
});

test("a quote is held for the ttl so a 402 and its paid retry see the same price", async () => {
  const c = clock();
  const { s, calls } = source([10n, 99n]);
  const p = createPricer({ tinycents: 1n, source: s, fallbackTinybar: 1n, ttlMs: 600_000, now: c.now });
  assert.equal((await p.quote()).tinybar, 10n);
  c.advance(599_999);
  assert.equal((await p.quote()).tinybar, 10n);
  assert.equal(calls.length, 1);
});

test("after the ttl the rate is read again", async () => {
  const c = clock();
  const { s, calls } = source([10n, 99n]);
  const p = createPricer({ tinycents: 1n, source: s, fallbackTinybar: 1n, ttlMs: 600_000, now: c.now });
  await p.quote();
  c.advance(600_000);
  assert.equal((await p.quote()).tinybar, 99n);
  assert.equal(calls.length, 2);
});

test("when the contract cannot be read the last good quote is used, until it is too old", async () => {
  const c = clock();
  const { s } = source([10n, new Error("rpc down")]);
  const p = createPricer({ tinycents: 1n, source: s, fallbackTinybar: 7n, ttlMs: 600_000, maxStaleMs: 3_600_000, now: c.now });
  await p.quote();
  c.advance(700_000);
  const q = await p.quote();
  assert.deepEqual([q.tinybar, q.basis], [10n, "exchange-rate"]);
  c.advance(3_000_000); // 3.7M ms since the good read: over the hour
  const stale = await p.quote();
  assert.deepEqual([stale.tinybar, stale.basis], [7n, "fixed-fallback"]);
});

test("a rate that was never read falls back to the fixed price and says so", async () => {
  const logs: string[] = [];
  const { s } = source([new Error("rpc down")]);
  const p = createPricer({ tinycents: 1n, source: s, fallbackTinybar: 7n, log: (l) => logs.push(l) });
  const q = await p.quote();
  assert.deepEqual([q.tinybar, q.basis], [7n, "fixed-fallback"]);
  assert.ok(logs.some((l) => /fixed fallback/.test(l)));
});

test("a zero or negative rate is not trusted", async () => {
  for (const bad of [0n, -5n]) {
    const { s } = source([bad]);
    const q = await createPricer({ tinycents: 1n, source: s, fallbackTinybar: 7n }).quote();
    assert.deepEqual([q.tinybar, q.basis], [7n, "fixed-fallback"]);
  }
});

test("quotes asked at the same moment share one read", async () => {
  const { s, calls } = source([10n]);
  const p = createPricer({ tinycents: 1n, source: s, fallbackTinybar: 1n });
  const qs = await Promise.all([p.quote(), p.quote(), p.quote()]);
  assert.equal(calls.length, 1);
  assert.ok(qs.every((q) => q.tinybar === 10n));
});

test("the staleness limit is exact: one millisecond under it still uses the rate, at it the fallback applies", async () => {
  const c = clock();
  const { s } = source([10n, new Error("rpc down")]);
  const p = createPricer({ tinycents: 1n, source: s, fallbackTinybar: 7n, ttlMs: 600_000, maxStaleMs: 3_600_000, now: c.now });
  await p.quote();
  c.advance(3_599_999);
  assert.equal((await p.quote()).basis, "exchange-rate");
  c.advance(1);
  assert.equal((await p.quote()).basis, "fixed-fallback");
});
