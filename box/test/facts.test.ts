import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { gatherFacts, mirrorTxId, payersOf, factsHash, Recorder, RECENT_RECEIPTS, type ChainReader, type FactsConfig } from "../agent/facts.js";

const M = "http://mirror.test";
const CFG: FactsConfig = {
  agent: { name: "lendera", evmAddress: "0xAAA", hederaAccount: "0.0.50", ensName: "lendera.namegate.eth" },
  servicer: "0xSERV", bond: "0xBOND", auction: "0xAUCT", ledgerTopic: "0.0.77", mirrorOrigin: M,
};
const chain: ChainReader = {
  blockNumber: async () => 1000n,
  servicer: async () => ({ issuer: "0xISS", operator: "0xOPR", vault: "0xVLT", distributor: "0xDST", reserve: "5" }),
  bond: async () => ({ name: "Bond", nominalValue: "1000000" }),
  auction: async () => ({ floorPriceQ96: "1", clearingPriceQ96: "2", q96: (1n << 96n).toString(), tokenUnitRaw: "1000000" }),
  mandateOnChain: async () => ({ set: true, maxPricePerToken: "30", maxExposure: "300" }),
  hookSpent: async (_hook, agent) => (agent === "0xAAA" ? "7" : "0"),
  hookOf: async () => "0xHOOK",
  hookRevenueLimit: async () => ({ committedTinybar: "400", limitTinybar: "1000", multipleBps: "10000", revenueSource: "0xSERV" }),
  ensMandate: async () => ({ maxPrice: "30", maxExposure: "300" }),
  tinybarPerUsd: async () => "400000000",
  batchEvents: async () => [{ nonce: "1", credited: "10" }],
  bidEvents: async () => [{ id: "0", owner: "0xAAA" }],
  chip: async (servicer) => ({ trust: "0xTRUST", ekHash: "0xEK", ekVerified: true, ekVerifiedAtS: 100, pledges: [{ bond: servicer, atS: 140 }], pledgedToThisServicer: true, challenges: [], earlierBond: null, note: "n" }),
};

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
const rev = (n: number, payer: string, amount: string, tx: string) => ({ sequence_number: n, message: b64({ v: 1, type: "revenue", receiptId: `r${n}`, at: 1000 + n, payer, amountTinybar: amount, paymentTx: tx }) });
const tx = (id: string, ts: string, transfers: Array<[string, number]>, name = "CRYPTOTRANSFER") => ({ consensus_timestamp: ts, name, result: "SUCCESS", transaction_id: id, transfers: transfers.map(([account, amount]) => ({ account, amount })) });

// Accounts: 0.0.900 (payer, funded by 0.0.11 the ISSUER, a related account), 0.0.901 (payer, funded by 0.0.800 which was funded by the issuer)
const routes: Record<string, unknown> = {
  "/api/v1/accounts/0xSERV": { account: "0.0.300" },
  "/api/v1/accounts/0xISS": { account: "0.0.11" },
  "/api/v1/accounts/0xOPR": { account: "0.0.12" },
  "/api/v1/accounts/0xVLT": { account: "0.0.13" },
  "/api/v1/accounts/0xDST": { account: "0.0.14" },
  "/api/v1/topics/0.0.77/messages?order=asc&limit=100": {
    messages: [
      rev(1, "0.0.900", "1000", "0.0.5@1000.1"),
      { sequence_number: 2, message: b64({ v: 1, type: "heartbeat", at: 1 }) },
      { sequence_number: 3, message: Buffer.from("not json").toString("base64") },
      rev(4, "0.0.901", "2000", "0.0.5@1000.2"),
      rev(5, "0.0.900", "500", "0.0.5@1000.3"),
    ],
    links: { next: null },
  },
  "/api/v1/transactions/0.0.5-1000-1": { transactions: [tx("a", "1000.1", [["0.0.900", -1000], ["0.0.300", 1000], ["0.0.98", 1]])] },
  "/api/v1/transactions/0.0.5-1000-2": { transactions: [tx("b", "1000.2", [["0.0.901", -2000], ["0.0.300", 2000]])] },
  "/api/v1/transactions/0.0.5-1000-3": { transactions: [] },
  "/api/v1/accounts/0.0.50": { created_timestamp: "1.0", balance: { balance: 123456 } },
  "/api/v1/accounts/0.0.900": { created_timestamp: "900.5", key: { _type: "ECDSA_SECP256K1" }, balance: { balance: 42 } },
  "/api/v1/accounts/0.0.901": { created_timestamp: "950.5", key: { _type: "ECDSA_SECP256K1" }, balance: { balance: 43 } },
  "/api/v1/accounts/0.0.800": { created_timestamp: "940.1", balance: { balance: 1 } },
  "/api/v1/transactions?account.id=0.0.900&order=asc&limit=5&timestamp=gte:900.5": { transactions: [
    // funded by the issuer 0.0.11; 0.0.777 also received something; 0.0.98 is network plumbing with a non-zero amount
    tx("f1", "900.6", [["0.0.11", -5100], ["0.0.900", 5000], ["0.0.777", 100], ["0.0.98", 7], ["0.0.3", 0]]),
    // the payer SENT here, and a third party 0.0.779 also paid: neither is a funder of the payer
    tx("f1b", "900.7", [["0.0.900", -50], ["0.0.779", -10], ["0.0.778", 60]]),
  ] },
  "/api/v1/transactions?account.id=0.0.900&order=desc&limit=5": { transactions: [tx("a", "1000.1", [["0.0.900", -1000], ["0.0.300", 1000]])] },
  "/api/v1/transactions?account.id=0.0.901&order=asc&limit=5&timestamp=gte:950.5": { transactions: [tx("f2", "950.6", [["0.0.800", -3000], ["0.0.901", 3000]])] },
  "/api/v1/transactions?account.id=0.0.901&order=desc&limit=5": { transactions: [tx("b", "1000.2", [["0.0.901", -2000], ["0.0.300", 2000]])] },
  "/api/v1/transactions?account.id=0.0.800&order=asc&limit=5&timestamp=gte:940.1": { transactions: [tx("g", "940.2", [["0.0.11", -9000], ["0.0.800", 9000]])] },
  "/api/v1/transactions?account.id=0.0.800&order=desc&limit=5": { transactions: [tx("g", "940.2", [["0.0.11", -9000], ["0.0.800", 9000]])] },
};
const fetched: string[] = [];
const rec = () => {
  fetched.length = 0;
  return new Recorder(async (url) => {
    const path = url.replace(M, "");
    fetched.push(path);
    if (!(path in routes)) return { status: 404, text: "{}" };
    return { status: 200, text: JSON.stringify(routes[path]) };
  });
};

test("transaction ids from receipts become the mirror node's form", () => {
  assert.equal(mirrorTxId("0.0.7162784@1796328933.321054453"), "0.0.7162784-1796328933-321054453");
  assert.throws(() => mirrorTxId("garbage"), /unreadable/);
  assert.throws(() => mirrorTxId("0.0.1@5"), /unreadable/);
});

test("receipts come only from revenue messages on the ledger topic, in order, and non-revenue or unreadable messages are skipped", async () => {
  const f = (await gatherFacts(CFG, chain, rec(), 5000)) as { revenue: { receiptCount: number; recentReceipts: Array<{ id: string; payer: string }> } };
  assert.deepEqual(f.revenue.recentReceipts.map((r) => r.id), ["r1", "r4", "r5"]);
  assert.equal(f.revenue.receiptCount, 3);
  assert.deepEqual(payersOf(f), ["0.0.900", "0.0.901"]);
});

test("each receipt is checked against its payment transaction on the ledger; a missing transaction is recorded as absent", async () => {
  const f = (await gatherFacts(CFG, chain, rec(), 5000)) as { revenue: { recentReceipts: Array<{ id: string; onLedger: null | { payerAmountTinybar: string; servicerAmountTinybar: string; result: string } }> } };
  const [r1, r4, r5] = f.revenue.recentReceipts;
  assert.deepEqual(r1.onLedger, { result: "SUCCESS", consensusS: 1000, payerAmountTinybar: "-1000", servicerAmountTinybar: "1000" });
  assert.equal(r4.onLedger?.payerAmountTinybar, "-2000");
  assert.equal(r5.onLedger, null);
});

test("the ledger check is summarised: how many receipts were checked, how many agree with the ledger, and every one that does not", async () => {
  const f = (await gatherFacts(CFG, chain, rec(), 5000)) as { revenue: { ledgerCheck: { checked: number; agreeing: number; notAgreeing: Array<{ id: string; onLedger: unknown }> } } };
  assert.equal(f.revenue.ledgerCheck.checked, 3);
  assert.equal(f.revenue.ledgerCheck.agreeing, 2);
  assert.deepEqual(f.revenue.ledgerCheck.notAgreeing.map((r) => r.id), ["r5"]);
  assert.equal(f.revenue.ledgerCheck.notAgreeing[0].onLedger, null);
});

// A topic with many receipts: the published facts must not grow with the number of receipts, but totals and the ledger check must cover all of them.
function bigTopic(n: number, mismatchEvery = 0) {
  const msgs = Array.from({ length: n }, (_, i) => rev(i + 1, i % 2 ? "0.0.901" : "0.0.900", "1000", `0.0.5@2000.${i + 1}`));
  const routes2: Record<string, unknown> = { ...routes };
  routes2["/api/v1/topics/0.0.77/messages?order=asc&limit=100"] = { messages: msgs.slice(0, 100), links: { next: n > 100 ? "/api/v1/topics/0.0.77/messages?order=asc&limit=100&sequencenumber=gt:100" : null } };
  for (let p = 1; p * 100 < n; p++) routes2[`/api/v1/topics/0.0.77/messages?order=asc&limit=100&sequencenumber=gt:${p * 100}`] = { messages: msgs.slice(p * 100, p * 100 + 100), links: { next: (p + 1) * 100 < n ? `/api/v1/topics/0.0.77/messages?order=asc&limit=100&sequencenumber=gt:${(p + 1) * 100}` : null } };
  for (let i = 1; i <= n; i++) {
    const payer = (i - 1) % 2 ? "0.0.901" : "0.0.900";
    const bad = mismatchEvery > 0 && i % mismatchEvery === 0;
    routes2[`/api/v1/transactions/0.0.5-2000-${i}`] = { transactions: [tx(`t${i}`, `2000.${i}`, [[payer, -1000], ["0.0.300", bad ? 7 : 1000]])] };
  }
  return routes2;
}
const recWith = (r: Record<string, unknown>) => new Recorder(async (url) => (url.replace(M, "") in r ? { status: 200, text: JSON.stringify(r[url.replace(M, "")]) } : { status: 404, text: "{}" }));

test("with many receipts the facts carry only the most recent ones, while totals and the ledger check cover every receipt", async () => {
  const n = 250;
  const f = (await gatherFacts(CFG, chain, recWith(bigTopic(n, 50)), 5000)) as { revenue: { receiptCount: number; recentReceipts: Array<{ id: string }>; ledgerCheck: { checked: number; agreeing: number; notAgreeing: Array<{ id: string }> }; totalsByPayer: Record<string, { count: number; sumTinybar: string }> } };
  assert.equal(f.revenue.receiptCount, n);
  assert.equal(f.revenue.recentReceipts.length, RECENT_RECEIPTS);
  assert.equal(f.revenue.recentReceipts.at(-1)!.id, `r${n}`);
  assert.deepEqual(f.revenue.ledgerCheck.notAgreeing.map((r) => r.id), ["r50", "r100", "r150", "r200", "r250"]);
  assert.equal(f.revenue.ledgerCheck.agreeing, n - 5);
  assert.equal(f.revenue.totalsByPayer["0.0.900"].count + f.revenue.totalsByPayer["0.0.901"].count, n);
  assert.equal(f.revenue.totalsByPayer["0.0.900"].sumTinybar, String(125 * 1000));
});

test("the size of the facts does not grow with the number of receipts", async () => {
  const small = JSON.stringify(await gatherFacts(CFG, chain, recWith(bigTopic(30)), 5000)).length;
  const large = JSON.stringify(await gatherFacts(CFG, chain, recWith(bigTopic(600)), 5000)).length;
  assert.ok(large < small + 2000, `facts grew from ${small} to ${large} bytes for 570 more receipts`);
});

test("receipt payment queries are one source entry with a digest over every query and answer, and the digest changes if any answer changes", async () => {
  const r1 = recWith(bigTopic(5));
  const f1 = (await gatherFacts(CFG, chain, r1, 5000)) as { sources: Array<{ ref: string; sha256: string }> };
  const group = f1.sources.filter((x) => x.ref.includes("payment transactions of the revenue receipts"));
  assert.equal(group.length, 1);
  assert.match(group[0].ref, /5 queries/);
  assert.ok(!f1.sources.some((x) => x.ref.includes("/api/v1/transactions/0.0.5-2000-")), "no per-receipt source entries");
  const tweaked = bigTopic(5);
  (tweaked["/api/v1/transactions/0.0.5-2000-3"] as { transactions: Array<{ transfers: Array<{ amount: number }> }> }).transactions[0].transfers[1].amount = 999;
  const f2 = (await gatherFacts(CFG, chain, recWith(tweaked), 5000)) as { sources: Array<{ ref: string; sha256: string }> };
  assert.notEqual(f2.sources.find((x) => x.ref.includes("payment transactions"))!.sha256, group[0].sha256);
});

test("a ledger topic longer than the page limit is read to the end, and a topic that still has more says it was cut short", async () => {
  const f = (await gatherFacts(CFG, chain, recWith(bigTopic(450)), 5000)) as { revenue: { receiptCount: number; topicReadComplete: boolean } };
  assert.equal(f.revenue.receiptCount, 450);
  assert.equal(f.revenue.topicReadComplete, true);
  const endless = bigTopic(450);
  endless["/api/v1/topics/0.0.77/messages?order=asc&limit=100&sequencenumber=gt:400"] = { messages: [], links: { next: "/api/v1/topics/0.0.77/messages?order=asc&limit=100&sequencenumber=gt:400" } };
  const cut = (await gatherFacts(CFG, chain, recWith(endless), 5000)) as { revenue: { topicReadComplete: boolean } };
  assert.equal(cut.revenue.topicReadComplete, false);
});

test("totals per payer are plain sums, counts and first and last times", async () => {
  const f = (await gatherFacts(CFG, chain, rec(), 5000)) as { revenue: { totalsByPayer: Record<string, { count: number; sumTinybar: string; firstAtS: number; lastAtS: number }> } };
  assert.deepEqual(f.revenue.totalsByPayer["0.0.900"], { count: 2, sumTinybar: "1500", firstAtS: 1001, lastAtS: 1005 });
  assert.deepEqual(f.revenue.totalsByPayer["0.0.901"], { count: 1, sumTinybar: "2000", firstAtS: 1004, lastAtS: 1004 });
});

test("a payer's history names its first funders, and transfers it had with borrower-related accounts", async () => {
  const f = (await gatherFacts(CFG, chain, rec(), 5000)) as { payers: Record<string, { createdAtS: number; firstFunders: string[]; transfersWithBorrowerAccounts: Array<{ account: string; tinybar: string }>; balanceTinybar: string }> };
  const p900 = f.payers["0.0.900"];
  assert.equal(p900.createdAtS, 900);
  assert.equal(p900.balanceTinybar, "42");
  assert.deepEqual(p900.firstFunders, ["0.0.11"]); // not 0.0.777 (received too), not 0.0.779 (paid in a transaction the payer sent)
  // it paid the servicer account 0.0.300 (a related account) and received from the issuer 0.0.11
  const accounts = p900.transfersWithBorrowerAccounts.map((t) => t.account).sort();
  assert.deepEqual(accounts, ["0.0.11", "0.0.300"]);
});

test("a second-level funder's own history is included, and a funder that is a borrower account is not expanded", async () => {
  const f = (await gatherFacts(CFG, chain, rec(), 5000)) as { payers: Record<string, { firstFunders: string[]; funderHistories?: Record<string, { firstFunders: string[] }> }> };
  assert.deepEqual(f.payers["0.0.901"].firstFunders, ["0.0.800"]);
  assert.deepEqual(f.payers["0.0.901"].funderHistories?.["0.0.800"].firstFunders, ["0.0.11"]);
  assert.deepEqual(f.payers["0.0.900"].funderHistories, {}); // its only funder is the issuer, a related account
  assert.ok(!fetched.includes("/api/v1/accounts/0.0.11/x")); // no expansion fetch of the issuer's history
  assert.ok(!fetched.some((u) => u.includes("account.id=0.0.11&")));
});

test("a payer's raw transaction lists are not published (the model never saw them; their hashes are in the sources), and network plumbing is never named a funder", async () => {
  const f = (await gatherFacts(CFG, chain, rec(), 5000)) as { payers: Record<string, Record<string, unknown> & { firstFunders: string[] }> };
  for (const h of Object.values(f.payers)) {
    assert.ok(!("earliestTransactions" in h) && !("latestTransactions" in h));
    assert.ok(h.firstFunders.every((a) => !["0.0.3", "0.0.4", "0.0.98"].includes(a)));
  }
  assert.ok(JSON.stringify(f).includes("0.0.11")); // the derived facts still name the issuer as the funder
});

test("the facts carry the mandate (on-chain and ENS), the exposure spent, the bond, the auction with its bids, the servicer and batches", async () => {
  const f = (await gatherFacts(CFG, chain, rec(), 5000)) as Record<string, any>;
  assert.equal(f.schema, "lender-facts-v3");
  assert.equal(f.gatheredAtS, 5000);
  assert.deepEqual(f.mandate.onChainMirror, { set: true, maxPricePerToken: "30", maxExposure: "300" });
  assert.equal(f.mandate.exposureAlreadySpentTinybar, "7"); // the fake returns 7 only for this agent
  assert.deepEqual([f.mandate.ensRecords.maxPrice, f.mandate.ensRecords.name], ["30", "lendera.namegate.eth"]);
  assert.equal(f.agent.hbarBalanceTinybar, "123456");
  assert.equal(f.bond.nominalValue, "1000000");
  assert.equal(f.auction.hook, "0xHOOK");
  assert.equal(f.auction.currentBlock, "1000");
  assert.deepEqual(f.auction.bidsSoFar, [{ id: "0", owner: "0xAAA" }]);
  assert.equal(f.borrower.servicer.reserve, "5");
  assert.deepEqual(f.borrower.settledBatches, { count: 1, attestedTinybar: "0", creditedTinybar: "10", toReserveTinybar: "0", toOperatorTinybar: "0", firstAtS: null, lastAtS: null, recent: [{ nonce: "1", credited: "10" }] });
  assert.equal(f.exchangeRate.tinybarPerUsd, "400000000");
  assert.deepEqual([f.borrower.chip.ekVerified, f.borrower.chip.pledgedToThisServicer, f.borrower.chip.pledges[0].bond], [true, true, "0xSERV"]); // the fake echoes the servicer it was asked about
  assert.deepEqual(f.borrower.relatedAccounts.map((r: { role: string; account: string }) => [r.role, r.account]), [
    ["servicer contract", "0.0.300"], ["issuer", "0.0.11"], ["operator", "0.0.12"], ["fee vault", "0.0.13"], ["coupon distributor", "0.0.14"],
  ]);
});

test("every query is recorded with the hash of its exact answer", async () => {
  const r = rec();
  const f = (await gatherFacts(CFG, chain, r, 5000)) as { sources: Array<{ ref: string; sha256: string }> };
  const url = `${M}/api/v1/accounts/0xISS`;
  const entry = f.sources.find((s) => s.ref === url)!;
  assert.equal(entry.sha256, createHash("sha256").update(JSON.stringify({ account: "0.0.11" })).digest("hex"));
  assert.ok(f.sources.some((s) => s.ref.startsWith("chain: servicer")));
  assert.ok(f.sources.some((s) => s.ref === "chain: trust contract record of the chip behind 0xSERV"));
  assert.ok(f.sources.some((s) => s.ref.startsWith("ens: lendera.namegate.eth")));
  // one source per mirror fetch, except the receipt payment queries, which are one digest entry
  const receiptQueries = fetched.filter((u) => u.includes("/api/v1/transactions/0.0.5-")).length;
  assert.equal(f.sources.filter((s) => s.ref.startsWith(M)).length, fetched.length - receiptQueries);
});

test("an HTTP error from the mirror node stops the gathering instead of leaving a gap", async () => {
  const bad = new Recorder(async () => ({ status: 503, text: "down" }));
  await assert.rejects(gatherFacts(CFG, chain, bad, 5000), /HTTP 503/);
});

test("the facts hash is the sha256 of the JSON", async () => {
  const f = await gatherFacts(CFG, chain, rec(), 5000);
  assert.equal(factsHash(f), createHash("sha256").update(JSON.stringify(f)).digest("hex"));
});

test("facts.ts has no thresholds and passes no verdicts: no numeric comparisons beyond 0 and 1, no judgement words", () => {
  const src = readFileSync(fileURLToPath(new URL("../agent/facts.ts", import.meta.url)), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const comparisons = [...code.matchAll(/[<>]=?\s*(-?\d+n?)\b/g)].map((m) => m[1]);
  for (const c of comparisons) assert.ok(["0", "0n", "1", "1n"].includes(c), `comparison against ${c}`);
  assert.ok(!/\b(threshold|suspicious|score|wash|risk|trusted|trustworthy|independent|discount|haircut|flag)\w*/i.test(code), "judgement word in code");
});

test("settled batches are summarised (count, totals, first and last time) with only the newest few listed, so the facts do not grow with every batch", async () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ nonce: String(i), attested: "100", credited: "100", toReserve: "60", toOperator: "40", atS: String(1000 + i), txHash: `0x${i}` }));
  const f = (await gatherFacts(CFG, { ...chain, batchEvents: async () => many }, rec(), 5000)) as { borrower: { settledBatches: { count: number; attestedTinybar: string; creditedTinybar: string; toReserveTinybar: string; toOperatorTinybar: string; firstAtS: number; lastAtS: number; recent: Array<{ nonce: string }> } } };
  const b = f.borrower.settledBatches;
  assert.deepEqual([b.count, b.attestedTinybar, b.creditedTinybar, b.toReserveTinybar, b.toOperatorTinybar, b.firstAtS, b.lastAtS], [300, "30000", "30000", "18000", "12000", 1000, 1299]);
  assert.deepEqual(b.recent.map((x) => x.nonce), ["295", "296", "297", "298", "299"]);
  const small = JSON.stringify(await gatherFacts(CFG, { ...chain, batchEvents: async () => many.slice(0, 10) }, rec(), 5000)).length;
  const large = JSON.stringify(await gatherFacts(CFG, { ...chain, batchEvents: async () => many }, rec(), 5000)).length;
  assert.ok(large < small + 600, `facts grew from ${small} to ${large} bytes for 290 more batches`);
});

test("the auction's prices are also given in the mandate's unit, tinybar per whole token (the Q96 numbers are not a price a model should copy)", async () => {
  const Q96 = 1n << 96n;
  const ch = { ...chain, auction: async () => ({ floorPriceQ96: (10n * Q96 / 1_000_000n * 1_000_000n).toString(), tickSpacingQ96: (Q96 / 10n).toString(), clearingPriceQ96: (40n * Q96 / 1_000_000n * 1_000_000n).toString(), q96: Q96.toString(), tokenUnitRaw: "1000000" }) };
  const f = (await gatherFacts(CFG, ch, rec(), 5000)) as { auction: { pricesPerTokenTinybar: { floor: string; clearing: string; tickSpacing: string; unit: string } } };
  assert.equal(f.auction.pricesPerTokenTinybar.floor, "10000000");
  assert.equal(f.auction.pricesPerTokenTinybar.clearing, "40000000");
  assert.equal(f.auction.pricesPerTokenTinybar.tickSpacing, "100000");
  assert.match(f.auction.pricesPerTokenTinybar.unit, /tinybar per whole token/);
});

test("a receipt disagrees with the ledger if the payer was debited a different amount, or the payment did not succeed, even when the servicer was credited the claimed amount", async () => {
  const r = bigTopic(3);
  (r["/api/v1/transactions/0.0.5-2000-1"] as { transactions: Array<{ transfers: Array<{ amount: number }> }> }).transactions[0].transfers[0].amount = -999;
  (r["/api/v1/transactions/0.0.5-2000-2"] as { transactions: Array<{ result: string }> }).transactions[0].result = "INSUFFICIENT_PAYER_BALANCE";
  const f = (await gatherFacts(CFG, chain, recWith(r), 5000)) as { revenue: { ledgerCheck: { agreeing: number; notAgreeing: Array<{ id: string }> } } };
  assert.deepEqual(f.revenue.ledgerCheck.notAgreeing.map((x) => x.id), ["r1", "r2"]);
  assert.equal(f.revenue.ledgerCheck.agreeing, 1);
});

test("the auction facts carry the borrower's revenue limit and the room left under it, or null for a hook without one", async () => {
  const f = (await gatherFacts(CFG, chain, rec(), 5000)) as { auction: { revenueLimit: Record<string, string> | null } };
  assert.deepEqual(f.auction.revenueLimit, { committedTinybar: "400", limitTinybar: "1000", multipleBps: "10000", revenueSource: "0xSERV", roomTinybar: "600", note: f.auction.revenueLimit!.note });
  assert.match(f.auction.revenueLimit!.note, /all bidders together/);
  const over = (await gatherFacts(CFG, { ...chain, hookRevenueLimit: async () => ({ committedTinybar: "1200", limitTinybar: "1000", multipleBps: "10000", revenueSource: "0xSERV" }) }, rec(), 5000)) as { auction: { revenueLimit: Record<string, string> } };
  assert.equal(over.auction.revenueLimit.roomTinybar, "0");
  const none = (await gatherFacts(CFG, { ...chain, hookRevenueLimit: async () => null }, rec(), 5000)) as { auction: { revenueLimit: unknown } };
  assert.equal(none.auction.revenueLimit, null);
});
