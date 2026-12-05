import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain JS module shared with the browser
import * as F from "../dashboard/fundsModel.js";

const MIRROR = "https://mirror.test";
type Resp = { ok: boolean; body?: unknown; throws?: boolean };
function fakeFetch(map: Record<string, Resp>) {
  const seen: string[] = [];
  const fn = async (url: string) => {
    seen.push(url);
    const r = map[url];
    if (!r) throw new Error(`unexpected ${url}`);
    if (r.throws) throw new Error("network down");
    return { ok: r.ok, json: async () => r.body };
  };
  return { fn, seen };
}
const acct = (balance: number | null, tokens?: Array<{ token_id: string; balance: number }>) => ({ ok: true, body: { balance: balance === null ? {} : { balance, tokens: tokens ?? [] } } });

test("status is low strictly below the floor, ok at or above it, unknown without a balance", () => {
  assert.equal(F.fundStatus(299n, 300n), "low");
  assert.equal(F.fundStatus(300n, 300n), "ok");
  assert.equal(F.fundStatus(301n, 300n), "ok");
  assert.equal(F.fundStatus(null, 300n), "unknown");
  assert.equal(F.fundStatus(undefined, 300n), "unknown");
});

test("floors are the measured job costs: box 3 HBAR, vault 6 HBAR, lender 2 HBAR and 0.02 USDC", () => {
  assert.equal(F.FLOORS.box.hbar, 300_000_000n);
  assert.equal(F.FLOORS.vault.hbar, 600_000_000n);
  assert.equal(F.FLOORS.lender.hbar, 200_000_000n);
  assert.equal(F.FLOORS.lender.usdc, 20_000n);
  assert.equal(F.FLOORS.box.usdc, undefined);
});

test("the box account reads its HBAR from the account endpoint and ignores tokens", async () => {
  const { fn, seen } = fakeFetch({ [`${MIRROR}/api/v1/accounts/0.0.1`]: acct(579_946_606, [{ token_id: F.USDC, balance: 1 }]) });
  const r = await F.readFund(fn, MIRROR, { name: "box", account: "0.0.1", role: "box" });
  assert.deepEqual(seen, [`${MIRROR}/api/v1/accounts/0.0.1`]);
  assert.equal(r.hbar, 579_946_606n);
  assert.equal(r.usdc, null);
  assert.equal(r.status, "ok");
  assert.equal(r.usdcFloor, null);
});

test("a box account under 3 HBAR is low and produces a warning naming it", async () => {
  const { fn } = fakeFetch({ [`${MIRROR}/api/v1/accounts/0.0.1`]: acct(63_000_000) });
  const rows = await F.readFunds(fn, MIRROR, [{ name: "box", account: "0.0.1", role: "box" }]);
  assert.equal(rows[0].status, "low");
  const w = F.fundWarnings(rows);
  assert.equal(w.length, 1);
  assert.match(w[0], /box \(0\.0\.1\) is low/);
});

test("a lender is low when its USDC is under the floor even with plenty of HBAR", async () => {
  const { fn } = fakeFetch({ [`${MIRROR}/api/v1/accounts/0.0.2`]: acct(1_500_000_000, [{ token_id: F.USDC, balance: 19_999 }]) });
  const r = await F.readFund(fn, MIRROR, { name: "lendera", account: "0.0.2", role: "lender" });
  assert.equal(r.usdc, 19_999n);
  assert.equal(r.status, "low");
});

test("a lender with no USDC association counts as zero USDC, so low", async () => {
  const { fn } = fakeFetch({ [`${MIRROR}/api/v1/accounts/0.0.2`]: acct(1_500_000_000, [{ token_id: "0.0.999", balance: 5 }]) });
  const r = await F.readFund(fn, MIRROR, { name: "lendera", account: "0.0.2", role: "lender" });
  assert.equal(r.usdc, 0n);
  assert.equal(r.status, "low");
});

test("a lender is low when its HBAR is under the floor even with plenty of USDC", async () => {
  const { fn } = fakeFetch({ [`${MIRROR}/api/v1/accounts/0.0.2`]: acct(199_999_999, [{ token_id: F.USDC, balance: 21_924_000 }]) });
  const r = await F.readFund(fn, MIRROR, { name: "lendera", account: "0.0.2", role: "lender" });
  assert.equal(r.status, "low");
});

test("a lender at both floors exactly is ok", async () => {
  const { fn } = fakeFetch({ [`${MIRROR}/api/v1/accounts/0.0.2`]: acct(200_000_000, [{ token_id: F.USDC, balance: 20_000 }]) });
  const r = await F.readFund(fn, MIRROR, { name: "lendera", account: "0.0.2", role: "lender" });
  assert.equal(r.status, "ok");
  assert.deepEqual(F.fundWarnings([r]), []);
});

test("a vault under 6 HBAR is low", async () => {
  const { fn } = fakeFetch({ [`${MIRROR}/api/v1/accounts/0xv`]: acct(599_999_999) });
  const r = await F.readFund(fn, MIRROR, { name: "fee vault", account: "0xv", role: "vault" });
  assert.equal(r.status, "low");
});

test("a mirror error, a non-200 answer or a missing balance is unknown, never ok, and is warned about", async () => {
  const { fn } = fakeFetch({
    [`${MIRROR}/api/v1/accounts/0.0.3`]: { ok: false, body: {} },
    [`${MIRROR}/api/v1/accounts/0.0.4`]: { ok: true, throws: true },
    [`${MIRROR}/api/v1/accounts/0.0.5`]: acct(null),
  });
  const rows = await F.readFunds(fn, MIRROR, [
    { name: "a", account: "0.0.3", role: "box" },
    { name: "b", account: "0.0.4", role: "lender" },
    { name: "c", account: "0.0.5", role: "vault" },
  ]);
  assert.deepEqual(rows.map((r: { status: string }) => r.status), ["unknown", "unknown", "unknown"]);
  const w = F.fundWarnings(rows);
  assert.equal(w.length, 3);
  for (const line of w) assert.match(line, /could not be read/);
});

test("a lender whose HBAR is fine but whose USDC could not be read is unknown, and low wins over unknown", async () => {
  const { fn } = fakeFetch({
    [`${MIRROR}/api/v1/accounts/0.0.6`]: { ok: true, body: { balance: { balance: 1_000_000_000 } } },
    [`${MIRROR}/api/v1/accounts/0.0.7`]: { ok: true, body: { balance: { balance: 1 } } },
  });
  const ok = await F.readFund(fn, MIRROR, { name: "x", account: "0.0.6", role: "lender" });
  assert.equal(ok.usdc, null);
  assert.equal(ok.status, "unknown");
  const low = await F.readFund(fn, MIRROR, { name: "y", account: "0.0.7", role: "lender" });
  assert.equal(low.status, "low");
});

test("an unknown role is a programming error", async () => {
  const { fn } = fakeFetch({});
  await assert.rejects(F.readFund(fn, MIRROR, { name: "z", account: "0.0.8", role: "nope" }), /no floor/);
});

test("a non-200 answer is unknown even if its body looks like a balance", async () => {
  const { fn } = fakeFetch({ [`${MIRROR}/api/v1/accounts/0.0.9`]: { ok: false, body: { balance: { balance: 5_000_000_000 } } } });
  const r = await F.readFund(fn, MIRROR, { name: "box", account: "0.0.9", role: "box" });
  assert.equal(r.status, "unknown");
  assert.equal(r.hbar, null);
});
