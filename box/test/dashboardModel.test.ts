import { test } from "node:test";
import assert from "node:assert/strict";
import { toFunctionSelector } from "viem";
// @ts-expect-error plain JS module shared with the browser
import * as M from "../dashboard/model.js";
// @ts-expect-error plain JS module
import { SELECTORS, ERRORS } from "../dashboard/selectors.js";
import { readFileSync } from "node:fs";
import { presenceFrom as tsPresence } from "../src/presence.js";
import { servicerAbi } from "../src/servicer.js";

// Every selector and error the pages use is checked against the compiled ABIs of the real contracts (Foundry artifacts in
// box/out, which is not committed: run `forge build` first).
const artifact = (file: string, name: string) => JSON.parse(readFileSync(new URL(`../out/${file}/${name}.json`, import.meta.url), "utf8")).abi as Array<{ type: string; name: string; inputs: Array<{ type: string }> }>;
const ABIS = [artifact("BondServicer.sol", "BondServicer"), artifact("TpmTrust.sol", "TpmTrust"), artifact("ContinuousClearingAuction.sol", "ContinuousClearingAuction"), artifact("RevenueBackedHook.sol", "RevenueBackedHook"), artifact("MandateMirror.sol", "MandateMirror")].flat();
const sigOf = (x: { name: string; inputs: Array<{ type: string }> }) => `${x.name}(${x.inputs.map((i) => i.type).join(",")})`;

test("every selector the pages use belongs to a function of one of the deployed contracts", () => {
  const fns = new Map(ABIS.filter((x) => x.type === "function").map((x) => [toFunctionSelector(sigOf(x)), x.name]));
  for (const [name, sel] of Object.entries(SELECTORS) as Array<[string, string]>) assert.equal(fns.get(sel as `0x${string}`), name, `${name} ${sel}`);
});

test("every error the pages decode is an error of one of the deployed contracts or the CCA's hook wrapper", () => {
  const errs = new Set(ABIS.filter((x) => x.type === "error").map((x) => sigOf(x)));
  for (const sig of Object.values(ERRORS) as string[]) assert.ok(errs.has(sig), sig);
});

test("calldata is the selector alone, or the selector and a left-padded bytes32", () => {
  assert.equal(M.callData("reserve"), SELECTORS.reserve);
  const d = M.callData("pledgedTo", "0xabcd");
  assert.equal(d, SELECTORS.pledgedTo + "0".repeat(60) + "abcd");
  assert.equal(d.length, 10 + 64);
});

test("a result word decodes to a bigint and a short result is an error", () => {
  assert.equal(M.word("0x" + "0".repeat(63) + "5"), 5n);
  assert.equal(M.word("0x" + "f".repeat(64) + "00"), (1n << 256n) - 1n);
  assert.throws(() => M.word("0x12"), /short/);
});

const chainFixture = (o: Record<string, unknown> = {}) => ({ running: true, stalled: false, sweep: false, reserve: 50n, target: 100n, couponCount: 4n, couponsDone: 1n, nextCouponAt: 1_000n, ...o });

test("the verdict says what the contract says, most final state first", () => {
  assert.equal(M.verdictOf(chainFixture({ couponsDone: 4n })), "MATURED");
  assert.equal(M.verdictOf(chainFixture({ running: false, couponsDone: 0n })), "NOT STARTED");
  assert.equal(M.verdictOf(chainFixture({ running: false, couponsDone: 2n })), "STOPPED");
  assert.equal(M.verdictOf(chainFixture({ stalled: true })), "STALLED");
  assert.equal(M.verdictOf(chainFixture({ sweep: true })), "SWEEP");
  assert.equal(M.verdictOf(chainFixture({ reserve: 100n })), "COVERED");
  assert.equal(M.verdictOf(chainFixture({ reserve: 99n })), "SHORT");
  assert.equal(M.verdictOf(chainFixture({ couponCount: 0n, running: false, couponsDone: 0n })), "NOT STARTED");
});

test("presence in the page gives the same answer as the presence reader the project tests", () => {
  const cases: Array<[number[], number]> = [[[], 100], [[100, 400], 450], [[100], 100 + 600], [[100], 100 + 601], [[100, 5000, 20], 5100]];
  for (const [seen, now] of cases) {
    const a = M.presenceFrom(seen, now);
    const b = tsPresence(seen, now);
    assert.equal(a.status, b.status);
    if (a.status !== "never-seen") assert.equal(a.lastSeen, (b as any).lastSeen);
  }
});

test("the topic reader follows the next link for a few pages so heartbeats do not crowd the batches out", async () => {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
  const page = (n: number, next: string | null) => ({ messages: [{ consensus_timestamp: `${1000 - n}.0`, sequence_number: 10 - n, message: b64({ type: "batch", nonce: n }) }], links: { next } });
  const urls: string[] = [];
  const fetchFn = async (url: string) => {
    urls.push(url);
    const n = urls.length;
    return { ok: true, json: async () => page(n, `/api/v1/topics/${M.CONFIG.topic}/messages?page=${n + 1}`) };
  };
  const r = await M.readTopic(fetchFn, M.CONFIG, 100, 3);
  assert.deepEqual(r.map((x: any) => x.body.nonce), [1, 2, 3]);
  assert.equal(urls.length, 3);
  assert.ok(urls[1].startsWith(M.CONFIG.mirror) && urls[1].endsWith("?page=2"));
  const short = await M.readTopic(async () => ({ ok: true, json: async () => page(1, null) }), M.CONFIG, 100, 5);
  assert.equal(short.length, 1);
});

const ev = (consensusS: number, body: unknown) => ({ consensusS, sequence: 1, body });

test("the view carries the newest heartbeat's settlement status, and nothing when there is no heartbeat", () => {
  const hb = (at: number, extra: object) => ev(at, { type: "heartbeat", at, pendingReceipts: 4, lastBatchNonce: 9, ...extra });
  const settlement = { failedAttempts: 3, lastError: "exceeds the balance", lastSettledAtS: 500, submitterBalanceTinybar: "62975804" };
  const v = M.deriveView(chainFixture(), [hb(990, { settlement }), hb(900, { settlement: { ...settlement, failedAttempts: 1 } })], null, 1_000);
  assert.deepEqual(v.settlement, { at: 990, pendingReceipts: 4, ...settlement });
  const old = M.deriveView(chainFixture(), [hb(990, {})], null, 1_000);
  assert.deepEqual(old.settlement, { at: 990, pendingReceipts: 4, failedAttempts: null, lastError: null, lastSettledAtS: null, submitterBalanceTinybar: null });
  assert.equal(M.deriveView(chainFixture(), [ev(990, { type: "batch", nonce: 1, receipts: 1, totalTinybar: "1" })], null, 1_000).settlement, null);
});

test("the view lists batches, revenue and costs from the topic, counts distinct payers, and measures the countdown and the shortfall", () => {
  const events = [
    ev(990, { type: "batch", nonce: 7, receipts: 3, totalTinybar: "3061641" }),
    ev(980, { type: "revenue", payer: "0.0.1", amountTinybar: "1020547" }),
    ev(970, { type: "revenue", payer: "0.0.1", amountTinybar: "1020547" }),
    ev(960, { type: "revenue", payer: "0.0.2", amountTinybar: "1020547" }),
    ev(950, { type: "cost", counterparty: "api.rhizo.reza.dev", amount: "2000", asset: "0.0.429274" }),
    ev(940, { type: "heartbeat" }),
    ev(930, null),
  ];
  const v = M.deriveView(chainFixture(), events, { price: 1 }, 1_000);
  assert.equal(v.verdict, "SHORT");
  assert.equal(v.presence.status, "online");
  assert.equal(v.batches.length, 1);
  assert.equal(v.batches[0].totalTinybar, 3061641n);
  assert.equal(v.revenue.length, 3);
  assert.equal(v.distinctPayers, 2);
  assert.deepEqual(v.costs, [{ at: 950, counterparty: "api.rhizo.reza.dev", amount: "2000", asset: "0.0.429274" }]);
  assert.equal(v.secondsToCoupon, 0);
  assert.equal(v.shortfall, 50n);
  const idle = M.deriveView(chainFixture({ running: false, reserve: 500n }), [], null, 1_000);
  assert.equal(idle.secondsToCoupon, null);
  assert.equal(idle.shortfall, 0n);
  assert.equal(idle.presence.status, "never-seen");
  assert.equal(idle.quote, null);
});

test("times print in IST only, and the clock and HBAR formats are exact", () => {
  assert.equal(M.istTime(0), "05:30:00 IST");
  assert.equal(M.istTime(1_796_386_000), "17:36:40 IST"); // 2026-12-04T12:06:40Z
  assert.equal(M.istStamp(1_796_386_000), "Fri 4 Dec, 17:36 IST");
  assert.equal(M.istStamp(1_796_386_000 + 86_400 * 2), "Sun 6 Dec, 17:36 IST");
  assert.equal(M.clock(754), "12:34");
  assert.equal(M.clock(3725), "1:02:05");
  assert.equal(M.clock(0), "00:00");
  assert.equal(M.clock(-61), "-01:01");
  assert.equal(M.hbar(100_000_000n), "1.0000");
  assert.equal(M.hbar(31_565_911n), "0.3156"); // truncated, not rounded to .3157
  assert.equal(M.hbar(-5n, 2), "-0.00");
  assert.equal(M.hbar(250_000_000n, 0), "2");
  assert.equal(M.shortId("0.0.11726429"), "0.0.11726429");
  assert.equal(M.shortId("0x1349632fef7db1070061e5d76c3d2bcff52ecef6"), "0x134963…2ecef6");
});

test("readChain asks the mirror node for every getter and decodes the words", async () => {
  const seen: string[] = [];
  const values: Record<string, bigint> = { [SELECTORS.reserve]: 31_565_911n, [SELECTORS.target]: 100_000_000n, [SELECTORS.running]: 1n, [SELECTORS.pledgedTo]: 1n };
  const fetchFn = async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    seen.push(body.data.slice(0, 10));
    const v = values[body.data.slice(0, 10)] ?? 0n;
    return { ok: true, json: async () => ({ result: "0x" + v.toString(16).padStart(64, "0") }) };
  };
  const c = await M.readChain(fetchFn);
  assert.equal(c.reserve, 31_565_911n);
  assert.equal(c.target, 100_000_000n);
  assert.equal(c.running, true);
  assert.equal(c.stalled, false);
  assert.equal(c.chipPledged, true);
  assert.equal(c.chipVerifiedAt, 0);
  assert.ok(seen.includes(SELECTORS.pledgedTo) && seen.includes(SELECTORS.ekVerifiedAt));
  await assert.rejects(M.readChain(async () => ({ ok: false, status: 502 })), /502/);
});

test("the topic reader parses our JSON, skips anything else and leaves chunked messages as unreadable", async () => {
  const b64 = (o: unknown) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64");
  const msgs = [
    { consensus_timestamp: "1796386000.123456789", sequence_number: 9, message: b64({ type: "heartbeat" }) },
    { consensus_timestamp: "1796385000.000000001", sequence_number: 8, message: b64("not json") },
    { consensus_timestamp: "1796384000.5", sequence_number: 7, message: b64({ type: "revenue" }), chunk_info: { total: 2, number: 1 } },
  ];
  const r = await M.readTopic(async (url: string) => ({ ok: true, json: async () => ({ messages: msgs }), _u: url }));
  assert.deepEqual(r.map((x: any) => [x.consensusS, x.body?.type ?? null]), [[1796386000, "heartbeat"], [1796385000, null], [1796384000, null]]);
});

test("the live bond is the default; ?bond=first selects the matured one; anything else is the live one", () => {
  assert.equal(M.bondKey(""), "second");
  assert.equal(M.bondKey("?x=1"), "second");
  assert.equal(M.bondKey("?bond=first"), "first");
  assert.equal(M.bondKey("?a=1&bond=first"), "first");
  assert.equal(M.bondKey("?bond=second"), "second");
  assert.equal(M.bondKey("?bond=FIRST"), "second");
  assert.equal(M.bondKey(undefined), "second");
});

test("each bond has its own servicer, trust, vault and ledger topic, and no two bonds share one", () => {
  const { second, first } = M.BONDS;
  for (const k of ["servicer", "trust", "vault", "topic"] as const) {
    assert.ok(second[k] && first[k], k);
    assert.notEqual(second[k].toLowerCase(), first[k].toLowerCase(), `the two bonds share a ${k}`);
  }
  assert.equal(M.CONFIG.servicer, second.servicer, "the config defaults to the live bond");
});
