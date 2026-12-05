import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import { CostLedger, type Cost } from "../service/costs.js";
import { buyInput, parsePaymentRequired, parsePaymentResponse } from "../service/inputs.js";
import { ledgerEvents } from "../service/hcs.js";
import { Ledger } from "../service/receipts.js";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
const ASSET = "0.0.429274";
const NET = "hedera:testnet";

const cost = (tx: string, amount = "2000", over: Partial<Cost> = {}): Cost => ({
  v: 1, ts: 1000, counterparty: "seller.test", payTo: "0.0.5", network: NET, asset: ASSET, amount, paymentTx: tx,
  model: "m", promptSha256: "p", outputSha256: "o", purpose: "test", ...over,
});
const ledger = () => new CostLedger(join(mkdtempSync(join(tmpdir(), "costs-")), "costs.ndjson"));

/** A seller: answers unpaid requests with a 402 quote and paid ones (header x-paid) with a completion. */
function seller(ask: Record<string, string>, opts: { paidStatus?: number; omitReceipt?: boolean; failedReceipt?: boolean; noText?: boolean } = {}) {
  let hits = 0;
  const server: Server = createServer((req, res) => {
    hits++;
    req.resume();
    req.on("end", () => {
      if (req.headers["x-paid"] !== "1") {
        res.writeHead(402, { "payment-required": b64({ x402Version: 2, accepts: [ask] }) }).end("{}");
        return;
      }
      const h: Record<string, string> = { "content-type": "application/json" };
      if (!opts.omitReceipt) h["payment-response"] = b64({ success: !opts.failedReceipt, transaction: "0.0.9@1.2", network: NET, payer: "0.0.7" });
      res.writeHead(opts.paidStatus ?? 200, h).end(JSON.stringify(opts.noText ? {} : { choices: [{ message: { content: "answer" } }] }));
    });
  });
  return new Promise<{ url: string; close: () => void; hits: () => number }>((ok) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      ok({ url: `http://127.0.0.1:${port}/v1`, close: () => server.close(), hits: () => hits });
    });
  });
}
const payer = (calls: { n: number }) => (url: string, init: RequestInit) => {
  calls.n++;
  return fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), "x-paid": "1" } });
};
const allowed = (over: Partial<{ maxPerPayment: bigint; budget: bigint; asset: string; network: string }> = {}) => ({ network: NET, asset: ASSET, maxPerPayment: 5000n, budget: 10000n, ...over });
const emptyLedger = () => { const d = mkdtempSync(join(tmpdir(), "led-")); return new Ledger(join(d, "r.ndjson"), join(d, "b.ndjson")); };
const GOOD = { network: NET, asset: ASSET, amount: "2000", payTo: "0.0.11716689" };

test("a bought input is recorded with who was paid, how much, the payment tx and hashes of prompt and answer", async () => {
  const s = await seller(GOOD);
  const costs = ledger();
  const calls = { n: 0 };
  const r = await buyInput({ pay: payer(calls), costs, endpoint: s.url, model: "m1", prompt: "hello", purpose: "demo", allowed: allowed(), now: () => 42 });
  s.close();
  assert.equal(r.output, "answer");
  assert.equal(calls.n, 1);
  const [c] = costs.all();
  assert.equal(c.amount, "2000");
  assert.equal(c.payTo, "0.0.11716689");
  assert.equal(c.paymentTx, "0.0.9@1.2");
  assert.equal(c.ts, 42);
  assert.equal(c.model, "m1");
  assert.equal(c.purpose, "demo");
  assert.match(c.counterparty, /^127\.0\.0\.1:\d+$/);
  assert.equal(c.promptSha256, "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
  assert.equal(c.outputSha256, createHash("sha256").update("answer").digest("hex"));
});

test("an asset other than the pinned one is refused before any payment is made", async () => {
  const s = await seller({ ...GOOD, asset: "0.0.0" });
  const calls = { n: 0 };
  await assert.rejects(buyInput({ pay: payer(calls), costs: ledger(), endpoint: s.url, model: "m", prompt: "p", purpose: "t", allowed: allowed() }), /only 0\.0\.429274/);
  s.close();
  assert.equal(calls.n, 0);
});

test("a network other than the pinned one is refused before any payment is made", async () => {
  const s = await seller({ ...GOOD, network: "hedera:mainnet" });
  const calls = { n: 0 };
  await assert.rejects(buyInput({ pay: payer(calls), costs: ledger(), endpoint: s.url, model: "m", prompt: "p", purpose: "t", allowed: allowed() }), /on hedera:testnet is allowed/);
  s.close();
  assert.equal(calls.n, 0);
});

test("a price over the per-payment cap is refused; at the cap it is paid", async () => {
  const over = await seller({ ...GOOD, amount: "5001" });
  const calls = { n: 0 };
  await assert.rejects(buyInput({ pay: payer(calls), costs: ledger(), endpoint: over.url, model: "m", prompt: "p", purpose: "t", allowed: allowed() }), /per-payment cap/);
  over.close();
  assert.equal(calls.n, 0);
  const at = await seller({ ...GOOD, amount: "5000" });
  const r = await buyInput({ pay: payer(calls), costs: ledger(), endpoint: at.url, model: "m", prompt: "p", purpose: "t", allowed: allowed() });
  at.close();
  assert.equal(r.cost.amount, "5000");
  assert.equal(calls.n, 1);
});

test("the budget counts what the ledger already shows: a payment that would pass it is refused, one that reaches it is paid", async () => {
  const costs = ledger();
  costs.append(cost("a", "8000"));
  const s = await seller(GOOD); // 2000: 8000 + 2000 = 10000 = budget, allowed
  const calls = { n: 0 };
  await buyInput({ pay: payer(calls), costs, endpoint: s.url, model: "m", prompt: "p", purpose: "t", allowed: allowed() });
  assert.equal(calls.n, 1);
  // now 10000 spent: budget used up
  await assert.rejects(buyInput({ pay: payer(calls), costs, endpoint: s.url, model: "m", prompt: "p", purpose: "t", allowed: allowed() }), /budget is used up/);
  s.close();
  assert.equal(calls.n, 1);
  const c2 = ledger();
  c2.append(cost("b", "8001"));
  const s2 = await seller(GOOD);
  await assert.rejects(buyInput({ pay: payer(calls), costs: c2, endpoint: s2.url, model: "m", prompt: "p", purpose: "t", allowed: allowed() }), /would pass the budget/);
  s2.close();
  assert.equal(calls.n, 1);
});

test("spending in another asset does not count against the budget", async () => {
  const costs = ledger();
  costs.append(cost("x", "999999", { asset: "0.0.0" }));
  assert.equal(costs.spent(NET, ASSET), 0n);
  assert.equal(costs.spent(NET, "0.0.0"), 999999n);
  costs.append(cost("y", "5", { network: "hedera:mainnet" }));
  assert.equal(costs.spent(NET, ASSET), 0n);
});

test("a seller that does not answer the first request with a 402 is not paid", async () => {
  const server = createServer((_q, r) => r.writeHead(200).end("{}"));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const calls = { n: 0 };
  await assert.rejects(buyInput({ pay: payer(calls), costs: ledger(), endpoint: url, model: "m", prompt: "p", purpose: "t", allowed: allowed() }), /expected a 402/);
  server.close();
  assert.equal(calls.n, 0);
});

test("a paid request that fails, has no receipt, an unconfirmed receipt or no text records no cost", async () => {
  for (const [opts, re] of [
    [{ paidStatus: 500 }, /HTTP 500/],
    [{ omitReceipt: true }, /no payment-response/],
    [{ failedReceipt: true }, /not confirmed/],
    [{ noText: true }, /no completion text/],
  ] as const) {
    const s = await seller(GOOD, opts);
    const costs = ledger();
    await assert.rejects(buyInput({ pay: payer({ n: 0 }), costs, endpoint: s.url, model: "m", prompt: "p", purpose: "t", allowed: allowed() }), re);
    s.close();
    assert.equal(costs.all().length, 0);
  }
});

/** A seller whose paid answers follow a script of statuses, then 200. */
function flaky(ask: Record<string, string>, statuses: number[]) {
  let paid = 0;
  const server: Server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.headers["x-paid"] !== "1") return void res.writeHead(402, { "payment-required": b64({ x402Version: 2, accepts: [ask] }) }).end("{}");
      const status = statuses[paid++] ?? 200;
      if (status !== 200) return void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "busy" } }));
      res.writeHead(200, { "content-type": "application/json", "payment-response": b64({ success: true, transaction: "0.0.9@1.2", network: NET, payer: "0.0.7" }) }).end(JSON.stringify({ choices: [{ message: { content: "answer" } }] }));
    });
  });
  return new Promise<{ url: string; close: () => void; paid: () => number }>((ok) => {
    server.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, close: () => server.close(), paid: () => paid }));
  });
}
const noWait = { sleep: async () => {}, retryDelayMs: 1 };
const ASK = { network: NET, asset: ASSET, amount: "2000", payTo: "0.0.5" };

test("a busy seller (429, 502, 503) is asked again and the one answer that succeeds is recorded once", async () => {
  for (const status of [429, 502, 503]) {
    const s = await flaky(ASK, [status, status]);
    try {
      const costs = ledger();
      const calls = { n: 0 };
      const r = await buyInput({ pay: payer(calls), costs, endpoint: s.url, model: "m", prompt: "p", purpose: "test", allowed: allowed(), ...noWait });
      assert.equal(r.output, "answer");
      assert.equal(calls.n, 3, `status ${status}: two refusals then the answer`);
      assert.equal(costs.all().length, 1, "only the answered call is a cost");
    } finally { s.close(); }
  }
});

test("a busy seller that stays busy is given up on after the retries, with no cost recorded", async () => {
  const s = await flaky(ASK, [429, 429, 429, 429, 429]);
  try {
    const costs = ledger();
    const calls = { n: 0 };
    await assert.rejects(buyInput({ pay: payer(calls), costs, endpoint: s.url, model: "m", prompt: "p", purpose: "test", allowed: allowed(), ...noWait }), /HTTP 429/);
    assert.equal(calls.n, 3, "the first try and two retries");
    assert.equal(costs.all().length, 0);
  } finally { s.close(); }
});

test("retries can be turned off, and a status that is not a busy signal is never retried", async () => {
  for (const [status, retries] of [[429, 0], [500, 2], [400, 2], [401, 2]] as const) {
    const s = await flaky(ASK, [status, status, status]);
    try {
      const calls = { n: 0 };
      await assert.rejects(buyInput({ pay: payer(calls), costs: ledger(), endpoint: s.url, model: "m", prompt: "p", purpose: "test", allowed: allowed(), retries, ...noWait }), new RegExp(`HTTP ${status}`));
      assert.equal(calls.n, 1, `status ${status} with retries ${retries}`);
    } finally { s.close(); }
  }
});

test("the retry waits between asks", async () => {
  const s = await flaky(ASK, [429, 503]);
  try {
    const waits: number[] = [];
    await buyInput({ pay: payer({ n: 0 }), costs: ledger(), endpoint: s.url, model: "m", prompt: "p", purpose: "test", allowed: allowed(), sleep: async (ms) => void waits.push(ms), retryDelayMs: 7 });
    assert.deepEqual(waits, [7, 7]);
  } finally { s.close(); }
});

test("the same payment cannot be recorded twice", () => {
  const costs = ledger();
  costs.append(cost("t1"));
  assert.throws(() => costs.append(cost("t1")), /already recorded/);
  costs.append(cost("t2"));
  assert.equal(costs.all().length, 2);
});

test("a torn last line is skipped and the next append starts on its own line", () => {
  const dir = mkdtempSync(join(tmpdir(), "costs-"));
  const path = join(dir, "costs.ndjson");
  const costs = new CostLedger(path);
  costs.append(cost("t1"));
  appendFileSync(path, '{"v":1,"ts":'); // crash mid-write
  assert.equal(costs.all().length, 1);
  costs.append(cost("t2"));
  assert.deepEqual(costs.all().map((c) => c.paymentTx), ["t1", "t2"]);
  assert.equal(readFileSync(path, "utf8").split("\n").filter((l) => l.startsWith('{"v":1,"ts":1000')).length, 2);
});

test("a missing ledger file reads as empty", () => {
  assert.deepEqual(new CostLedger(join(tmpdir(), "does-not-exist-costs.ndjson")).all(), []);
});

test("parsePaymentRequired and parsePaymentResponse reject malformed headers", () => {
  assert.throws(() => parsePaymentRequired(null), /no payment-required/);
  assert.throws(() => parsePaymentRequired(b64({ accepts: [] })), /no payment option/);
  assert.deepEqual(parsePaymentRequired(b64({ accepts: [GOOD] })), GOOD);
  assert.throws(() => parsePaymentResponse(null), /no payment-response/);
  assert.throws(() => parsePaymentResponse(b64({ success: true, transaction: "" })), /not confirmed/);
  assert.throws(() => parsePaymentResponse(b64({ success: false, transaction: "x" })), /not confirmed/);
  assert.equal(parsePaymentResponse(b64({ success: true, transaction: "x", network: NET, payer: "p" })).transaction, "x");
});

test("a cost becomes one HCS ledger event keyed by its payment, carrying what was paid and to whom", () => {
  const ev = ledgerEvents(emptyLedger(), undefined, [cost("0.0.9@1.2")]);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].key, "cost:0.0.9@1.2");
  const m = JSON.parse(ev[0].message);
  assert.equal(m.type, "cost");
  assert.equal(m.amount, "2000");
  assert.equal(m.asset, ASSET);
  assert.equal(m.payTo, "0.0.5");
  assert.equal(m.paymentTx, "0.0.9@1.2");
  assert.ok(Buffer.byteLength(ev[0].message) <= 1024);
});
