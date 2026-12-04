import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import express from "express";
import { createApp } from "../service/app.js";
import type { Llm } from "../service/llm.js";
import { Ledger } from "../service/receipts.js";

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** A stand-in facilitator that speaks the x402 HTTP protocol and approves or refuses on command. */
async function fakeFacilitator(opts: { settleOk?: () => boolean } = {}) {
  const calls = { verify: 0, settle: 0 };
  let n = 0;
  const f = express();
  f.use(express.json());
  f.get("/supported", (_q, r) =>
    r.json({ kinds: [{ x402Version: 2, scheme: "exact", network: "hedera:testnet", extra: { feePayer: "0.0.1" } }], extensions: [], signers: {} }),
  );
  f.post("/verify", (_q, r) => { calls.verify++; r.json({ isValid: true, payer: "0.0.4242" }); });
  f.post("/settle", (_q, r) => {
    calls.settle++;
    if (opts.settleOk && !opts.settleOk()) return void r.json({ success: false, errorReason: "insufficient_funds", transaction: "", network: "hedera:testnet" });
    r.json({ success: true, payer: "0.0.4242", transaction: `0.0.4242@17963${String(++n).padStart(5, "0")}.000000001`, network: "hedera:testnet" });
  });
  const server = createServer(f);
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}`, calls, close: () => server.close() };
}

async function boot(llm: Llm, facilitator: { url: string }, maxConcurrent = 1) {
  const dir = mkdtempSync(join(tmpdir(), "box-"));
  const ledger = new Ledger(join(dir, "r.ndjson"), join(dir, "b.ndjson"));
  const app = createApp({ ledger, llm, payTo: "0.0.99", priceTinybar: "1000000", facilitatorUrl: facilitator.url, maxConcurrent, log: () => {} });
  const server = createServer(app);
  const port = await listen(server);
  return { ledger, base: `http://127.0.0.1:${port}`, close: () => server.close() };
}

const echo: Llm = { complete: async (p, m) => ({ text: `answer to ${p}`, model: "test-model", promptTokens: 3, completionTokens: Math.min(m, 5) }) };
const post = (base: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/v1/complete`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

/** Builds the payment header a client would send, from the requirements the server announced. */
async function paymentHeader(base: string, body: unknown): Promise<string> {
  const unpaid = await post(base, body);
  assert.equal(unpaid.status, 402);
  const required = JSON.parse(Buffer.from(unpaid.headers.get("payment-required")!, "base64").toString("utf8"));
  const payload = { x402Version: required.x402Version, resource: required.resource, accepted: required.accepts[0], payload: { transaction: "AAAA" } };
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

test("an unpaid request is answered 402 and nothing runs", async () => {
  const fac = await fakeFacilitator();
  let ran = 0;
  const s = await boot({ complete: async (...a) => (ran++, echo.complete(...a)) }, fac);
  const res = await post(s.base, { prompt: "hi" });
  assert.equal(res.status, 402);
  const required = JSON.parse(Buffer.from(res.headers.get("payment-required")!, "base64").toString("utf8"));
  assert.equal(required.accepts[0].payTo, "0.0.99", "the money is asked for into the configured account");
  assert.equal(required.accepts[0].amount, "1000000");
  assert.equal(required.accepts[0].asset, "0.0.0");
  assert.equal(ran, 0);
  assert.equal(s.ledger.all().length, 0);
  assert.equal(fac.calls.settle, 0);
  s.close(); fac.close();
});

test("a paid request is answered and its receipt hashes the prompt and the answer", async () => {
  const fac = await fakeFacilitator();
  const s = await boot(echo, fac);
  const body = { prompt: "what is a coupon?", max_tokens: 20 };
  const res = await post(s.base, body, { "payment-signature": await paymentHeader(s.base, body) });
  assert.equal(res.status, 200);
  const j = (await res.json()) as { output: string };
  assert.equal(j.output, "answer to what is a coupon?");
  const [r] = s.ledger.all();
  assert.equal(r!.receipt.payer, "0.0.4242");
  assert.match(r!.receipt.txId, /^0\.0\.4242@/);
  assert.equal(r!.receipt.amountTinybar, "1000000");
  assert.equal(r!.receipt.promptSha256, sha("what is a coupon?"));
  assert.equal(r!.receipt.outputSha256, sha(j.output));
  assert.equal(fac.calls.settle, 1);
  s.close(); fac.close();
});

test("a malformed request is refused before any payment is asked for", async () => {
  const fac = await fakeFacilitator();
  const s = await boot(echo, fac);
  for (const body of [{}, { prompt: "" }, { prompt: "x".repeat(1001) }, { prompt: "x", max_tokens: 9999 }]) {
    const res = await post(s.base, body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 40));
  }
  assert.equal(fac.calls.verify + fac.calls.settle, 0);
  s.close(); fac.close();
});

test("a busy box refuses with 503 before asking for payment, and takes the next request once free", async () => {
  const fac = await fakeFacilitator();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const s = await boot({ complete: async (...a) => (await gate, echo.complete(...a)) }, fac);
  const body = { prompt: "slow" };
  const header = await paymentHeader(s.base, body);
  const first = post(s.base, body, { "payment-signature": header });
  await new Promise((r) => setTimeout(r, 150));
  let secondStatus: number;
  try {
    secondStatus = (await post(s.base, body)).status;
  } finally {
    release();
  }
  assert.equal(secondStatus, 503);
  assert.equal((await first).status, 200);
  assert.equal((await post(s.base, body)).status, 402, "slot released: the next request reaches the payment step");
  s.close(); fac.close();
});

test("a model failure returns 502 and the payment is not settled", async () => {
  const fac = await fakeFacilitator();
  const s = await boot({ complete: async () => { throw new Error("down"); } }, fac);
  const body = { prompt: "hi" };
  const res = await post(s.base, body, { "payment-signature": await paymentHeader(s.base, body) });
  assert.equal(res.status, 502);
  assert.equal(fac.calls.settle, 0);
  assert.equal(s.ledger.all().length, 0);
  s.close(); fac.close();
});

test("a payment the facilitator fails to settle yields no answer and no receipt", async () => {
  const fac = await fakeFacilitator({ settleOk: () => false });
  const s = await boot(echo, fac);
  const body = { prompt: "hi" };
  const res = await post(s.base, body, { "payment-signature": await paymentHeader(s.base, body) });
  assert.equal(res.status, 402);
  assert.equal(s.ledger.all().length, 0);
  s.close(); fac.close();
});

test("/info announces the price and recipient; /health reports pending receipts", async () => {
  const fac = await fakeFacilitator();
  const s = await boot(echo, fac);
  const info = (await (await fetch(`${s.base}/info`)).json()) as { payment: { payTo: string; amountTinybar: string } };
  assert.equal(info.payment.payTo, "0.0.99");
  assert.equal(info.payment.amountTinybar, "1000000");
  assert.equal(((await (await fetch(`${s.base}/health`)).json()) as { pending: number }).pending, 0);
  s.close(); fac.close();
});

test("/health carries the settlement status when the service provides one", async () => {
  const fac = await fakeFacilitator();
  const ledger = new Ledger(join(mkdtempSync(join(tmpdir(), "hs-")), "r.ndjson"), join(mkdtempSync(join(tmpdir(), "hs-")), "b.ndjson"));
  const status = { failedAttempts: 3, lastError: "exceeds the balance", lastSettledAtS: null, submitterBalanceTinybar: "100" };
  const app = createApp({ ledger, llm: echo, payTo: "0.0.99", priceTinybar: "1000000", facilitatorUrl: fac.url, settlement: () => status, log: () => {} });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    const h = (await (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/health`)).json()) as { ok: boolean; settlement: unknown };
    assert.equal(h.ok, true);
    assert.deepEqual(h.settlement, status);
  } finally {
    server.close(); fac.close();
  }
});

test("/ sends a browser to /info instead of a bare 404", async () => {
  const fac = await fakeFacilitator();
  const s = await boot(echo, fac);
  const res = await fetch(`${s.base}/`, { redirect: "manual" });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/info");
  s.close(); fac.close();
});

test("/ goes where rootRedirect says when it is set", async () => {
  const fac = await fakeFacilitator();
  const ledger = new Ledger(join(mkdtempSync(join(tmpdir(), "rr-")), "r.ndjson"), join(mkdtempSync(join(tmpdir(), "rr-")), "b.ndjson"));
  const app = createApp({ ledger, llm: echo, payTo: "0.0.99", priceTinybar: "1000000", facilitatorUrl: fac.url, rootRedirect: "/dashboard/", log: () => {} });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/`, { redirect: "manual" });
    assert.equal(res.headers.get("location"), "/dashboard/");
  } finally {
    server.close(); fac.close();
  }
});

test("a dynamic price is what the 402 asks for and what /info reports", async () => {
  const fac = await fakeFacilitator();
  const ledger = new Ledger(join(mkdtempSync(join(tmpdir(), "dyn-")), "r.ndjson"), join(mkdtempSync(join(tmpdir(), "dyn-")), "b.ndjson"));
  const app = createApp({ ledger, llm: echo, payTo: "0.0.99", priceTinybar: async () => ({ tinybar: 20_087_716n, basis: "exchange-rate" }), facilitatorUrl: fac.url, log: () => {} });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const info = (await (await fetch(`${base}/info`)).json()) as { payment: { amountTinybar: string; priceBasis: string } };
  assert.deepEqual([info.payment.amountTinybar, info.payment.priceBasis], ["20087716", "exchange-rate"]);
  const res = await fetch(`${base}/v1/complete`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "hi", maxTokens: 8 }) });
  assert.equal(res.status, 402);
  const required = JSON.parse(Buffer.from(res.headers.get("payment-required")!, "base64").toString("utf8"));
  assert.equal(required.accepts[0].amount, "20087716");
  server.close(); fac.close();
});

test("a rescue discount is reported by /info next to the price the 402 asks for, and a quote without one reports none", async () => {
  const fac = await fakeFacilitator();
  const mk = () => new Ledger(join(mkdtempSync(join(tmpdir(), "resc-")), "r.ndjson"), join(mkdtempSync(join(tmpdir(), "resc-")), "b.ndjson"));
  const rescue = { discountBps: "3000", fullPriceTinybar: "1000000", shortfallTinybar: "50", why: "reserve short" };
  const withRescue = createApp({ ledger: mk(), llm: echo, payTo: "0.0.99", priceTinybar: async () => ({ tinybar: 700_000n, basis: "exchange-rate", rescue }), facilitatorUrl: fac.url, log: () => {} });
  const plain = createApp({ ledger: mk(), llm: echo, payTo: "0.0.99", priceTinybar: async () => ({ tinybar: 1_000_000n, basis: "exchange-rate" }), facilitatorUrl: fac.url, log: () => {} });
  const s1 = withRescue.listen(0, "127.0.0.1");
  const s2 = plain.listen(0, "127.0.0.1");
  await Promise.all([new Promise((r) => s1.once("listening", r)), new Promise((r) => s2.once("listening", r))]);
  const url = (s: typeof s1) => `http://127.0.0.1:${(s.address() as { port: number }).port}`;
  const a = (await (await fetch(`${url(s1)}/info`)).json()) as { payment: { amountTinybar: string }; rescue?: unknown };
  assert.equal(a.payment.amountTinybar, "700000");
  assert.deepEqual(a.rescue, rescue);
  const res = await fetch(`${url(s1)}/v1/complete`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "hi", maxTokens: 8 }) });
  assert.equal(JSON.parse(Buffer.from(res.headers.get("payment-required")!, "base64").toString("utf8")).accepts[0].amount, "700000");
  const b = (await (await fetch(`${url(s2)}/info`)).json()) as { rescue?: unknown };
  assert.equal("rescue" in b, false);
  s1.close(); s2.close(); fac.close();
});

test("other origins may read /info and /health and nothing else: no CORS header or preflight answer on the paid route", async () => {
  const fac = await fakeFacilitator();
  const ledger = new Ledger(join(mkdtempSync(join(tmpdir(), "cors-")), "r.ndjson"), join(mkdtempSync(join(tmpdir(), "cors-")), "b.ndjson"));
  const app = createApp({ ledger, llm: echo, payTo: "0.0.99", priceTinybar: "1000000", facilitatorUrl: fac.url, log: () => {} });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  for (const path of ["/info", "/health"]) {
    const g = await fetch(`${base}${path}`);
    assert.equal(g.headers.get("access-control-allow-origin"), "*", path);
    const pre = await fetch(`${base}${path}`, { method: "OPTIONS", headers: { "access-control-request-headers": "ngrok-skip-browser-warning" } });
    assert.equal(pre.status, 204, path);
    assert.match(pre.headers.get("access-control-allow-headers") ?? "", /ngrok-skip-browser-warning/);
    assert.equal(pre.headers.get("access-control-allow-methods"), "GET, OPTIONS");
  }
  const paid = await fetch(`${base}/v1/complete`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "hi", maxTokens: 8 }) });
  assert.equal(paid.status, 402);
  assert.equal(paid.headers.get("access-control-allow-origin"), null);
  const preflightPaid = await fetch(`${base}/v1/complete`, { method: "OPTIONS" });
  assert.notEqual(preflightPaid.status, 204);
  assert.equal(preflightPaid.headers.get("access-control-allow-origin"), null);
  const post = await fetch(`${base}/info`, { method: "POST" });
  assert.equal(post.headers.get("access-control-allow-origin"), null);
  server.close(); fac.close();
});
