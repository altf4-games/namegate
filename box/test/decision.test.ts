import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPrompt, promptView, parseDecision, toBid, sha256, MAX_REASONING_CHARS, MAX_REASON_CHARS, type BidContext, type Decision, PROMPT_VERSION, PROMPT_VERSION_UNAWARE } from "../agent/decision.js";

const PAYERS = ["0.0.100", "0.0.200"];
const assess = (a = "0.0.100", b = "0.0.200") => [
  { account: a, independent: true, reason: "funded by an unrelated account" },
  { account: b, independent: false, reason: "funded by the issuer" },
];
const answer = (o: Record<string, unknown>) => JSON.stringify({ action: "bid", maxPricePerToken: "20000000", amountTinybar: "50000000", payerAssessments: assess(), reasoning: "because", ...o });

test("a well-formed bid answer is accepted, with bigint numbers", () => {
  const d = parseDecision(answer({}), PAYERS);
  assert.equal(d.action, "bid");
  assert.equal(d.maxPricePerToken, 20_000_000n);
  assert.equal(d.amountTinybar, 50_000_000n);
  assert.equal(d.payerAssessments.length, 2);
  assert.equal(d.reasoning, "because");
});

test("numbers may arrive as JSON numbers", () => {
  const d = parseDecision(answer({ maxPricePerToken: 123, amountTinybar: 456 }), PAYERS);
  assert.deepEqual([d.maxPricePerToken, d.amountTinybar], [123n, 456n]);
});

test("the JSON may be wrapped in prose or a code fence", () => {
  const d = parseDecision("Here is my answer:\n```json\n" + answer({}) + "\n```\nThanks.", PAYERS);
  assert.equal(d.action, "bid");
});

test("an abstention needs no price or amount and carries none", () => {
  const d = parseDecision(answer({ action: "abstain", maxPricePerToken: undefined, amountTinybar: undefined }), PAYERS);
  assert.deepEqual([d.action, d.maxPricePerToken, d.amountTinybar], ["abstain", undefined, undefined]);
});

test("malformed answers are rejected with a reason", () => {
  const cases: Array<[string, RegExp]> = [
    ["no json here", /no JSON object/],
    ["{ not json }", /could not be parsed/],
    [answer({ action: "buy" }), /"action"/],
    [answer({ reasoning: "  " }), /"reasoning"/],
    [answer({ reasoning: 5 }), /"reasoning"/],
    [answer({ payerAssessments: "x" }), /"payerAssessments" must be an array/],
    [answer({ maxPricePerToken: undefined }), /"maxPricePerToken" is required/],
    [answer({ amountTinybar: undefined }), /"amountTinybar" is required/],
    [answer({ maxPricePerToken: "0" }), /positive integer/],
    [answer({ maxPricePerToken: "-5" }), /positive integer/],
    [answer({ maxPricePerToken: "1.5" }), /positive integer/],
    [answer({ amountTinybar: "0" }), /"amountTinybar" must be a positive integer/],
    [answer({ amountTinybar: "12abc" }), /"amountTinybar" must be a positive integer/],
  ];
  for (const [text, re] of cases) assert.throws(() => parseDecision(text, PAYERS), re, text);
});

test("an assessment of an account that is not a payer in the facts is rejected", () => {
  assert.throws(() => parseDecision(answer({ payerAssessments: assess("0.0.100", "0.0.999") }), PAYERS), /not a payer in the facts: 0\.0\.999/);
});

test("a payer assessed twice, or left out, is rejected", () => {
  assert.throws(() => parseDecision(answer({ payerAssessments: assess("0.0.100", "0.0.100") }), PAYERS), /twice/);
  assert.throws(() => parseDecision(answer({ payerAssessments: [assess()[0]] }), PAYERS), /missing payers.*0\.0\.200/);
});

test("an assessment needs a boolean verdict and a reason", () => {
  assert.throws(() => parseDecision(answer({ payerAssessments: [{ account: "0.0.100", independent: "yes", reason: "r" }, assess()[1]] }), PAYERS), /independent must be true or false/);
  assert.throws(() => parseDecision(answer({ payerAssessments: [{ account: "0.0.100", independent: true, reason: "" }, assess()[1]] }), PAYERS), /reason must be a non-empty/);
});

test("no payers in the facts means an empty list of assessments is correct", () => {
  const d = parseDecision(answer({ payerAssessments: [] }), []);
  assert.equal(d.payerAssessments.length, 0);
});

test("long reasoning is cut to the limits and the cut is exact", () => {
  const d = parseDecision(answer({ reasoning: "x".repeat(MAX_REASONING_CHARS + 50), payerAssessments: assess().map((a) => ({ ...a, reason: "y".repeat(MAX_REASON_CHARS + 50) })) }), PAYERS);
  assert.equal(d.reasoning.length, MAX_REASONING_CHARS);
  assert.equal(d.payerAssessments[0].reason.length, MAX_REASON_CHARS);
  const exact = parseDecision(answer({ reasoning: "x".repeat(MAX_REASONING_CHARS) }), PAYERS);
  assert.equal(exact.reasoning.length, MAX_REASONING_CHARS);
});

// bid conversion
const Q96 = 1n << 96n;
const TICK = Q96 / 10n;
const FLOOR = TICK * 100n; // 10 tinybar per raw unit
const ctx = (over: Partial<BidContext> = {}): BidContext => ({ q96: Q96, tokenUnit: 1_000_000n, floorPriceQ96: FLOOR, tickSpacingQ96: TICK, clearingPriceQ96: FLOOR, ...over });
const bid = (price: bigint, amount = 1000n): Decision => ({ action: "bid", maxPricePerToken: price, amountTinybar: amount, payerAssessments: [], reasoning: "r" });

test("a price per token becomes a Q96 price per raw unit on a tick", () => {
  // 20,000,000 tinybar per token = 20 per raw unit = 2 x floor
  const p = toBid(bid(20_000_000n), ctx({ clearingPriceQ96: FLOOR }));
  assert.deepEqual(p, { kind: "bid", maxPriceQ96: FLOOR * 2n, amountTinybar: 1000n });
});

test("the price is rounded down to a tick, never up", () => {
  // 20,050,000 per token = 20.05 per raw unit: the tick is 0.1 per raw unit, so 20.0 (the .05 is dropped)
  const p = toBid(bid(20_050_000n), ctx());
  assert.equal((p as { maxPriceQ96: bigint }).maxPriceQ96, FLOOR * 2n);
  // 20,099,999 stays on 20.0; 20,100,000 reaches the next tick
  assert.equal((toBid(bid(20_099_999n), ctx()) as { maxPriceQ96: bigint }).maxPriceQ96, FLOOR * 2n);
  assert.equal((toBid(bid(20_100_000n), ctx()) as { maxPriceQ96: bigint }).maxPriceQ96, FLOOR * 2n + TICK);
});

test("a price not above the clearing price makes no bid, one tick above does", () => {
  const clearing = FLOOR + TICK * 5n; // 10.5 per raw unit
  const eq = toBid(bid(10_500_000n), ctx({ clearingPriceQ96: clearing }));
  assert.equal(eq.kind, "none");
  assert.match((eq as { why: string }).why, /not above the clearing price/);
  const above = toBid(bid(10_600_000n), ctx({ clearingPriceQ96: clearing }));
  assert.equal(above.kind, "bid");
});

test("a price below the floor makes no bid; exactly the floor is allowed when clearing is lower", () => {
  const below = toBid(bid(9_900_000n), ctx({ clearingPriceQ96: 0n }));
  assert.equal(below.kind, "none");
  assert.match((below as { why: string }).why, /below the floor/);
  assert.equal(toBid(bid(10_000_000n), ctx({ clearingPriceQ96: 0n })).kind, "bid");
});

test("the mandate is not applied here: an enormous price and amount pass straight through", () => {
  const p = toBid(bid(10n ** 12n, 10n ** 15n), ctx());
  assert.equal(p.kind, "bid");
  assert.equal((p as { amountTinybar: bigint }).amountTinybar, 10n ** 15n);
});

test("an abstention makes no bid", () => {
  const p = toBid({ action: "abstain", payerAssessments: [], reasoning: "r" }, ctx());
  assert.deepEqual(p, { kind: "none", why: "the agent abstained" });
});

test("a floor that is not a tick multiple is an error, not a silent mis-round", () => {
  assert.throws(() => toBid(bid(20_000_000n), ctx({ floorPriceQ96: FLOOR + 1n })), /multiple of the tick/);
});

test("the prompt carries the facts exactly and a retry carries the rejection reason", () => {
  const facts = { a: 1, payers: ["0.0.100"] };
  const p = buildPrompt(facts);
  assert.ok(p.includes(JSON.stringify(facts)));
  assert.ok(!p.includes("Your previous answer was rejected"));
  const r = buildPrompt(facts, "the JSON could not be parsed");
  assert.ok(r.includes("Your previous answer was rejected: the JSON could not be parsed"));
});

test("the instructions give no thresholds or rules about what makes revenue trustworthy", () => {
  const p = buildPrompt({});
  assert.ok(!/%/.test(p), "no percentages");
  assert.ok(!/\b(threshold|at least|at most|more than|less than|discount|haircut)\b/i.test(p), "no numeric rule words");
  assert.ok(!/\bif\b[^.]*\bthen\b/i.test(p), "no if-then rules");
});

test("sha256 is the hex digest", () => {
  assert.equal(sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("the prompt view drops the sources and every raw transaction list, at every funder depth, and keeps what a lender reads", () => {
  const tx = [{ atS: 1, kind: "CRYPTOTRANSFER" }];
  const facts = {
    schema: "s", sources: [{ ref: "x", sha256: "y" }], revenue: { total: 5 },
    payers: {
      "0.0.1": { createdAtS: 9, firstFunders: ["0.0.2"], transfersWithBorrowerAccounts: [{ account: "0.0.3" }], earliestTransactions: tx, latestTransactions: tx,
        funderHistories: { "0.0.2": { firstFunders: ["0.0.4"], earliestTransactions: tx, latestTransactions: tx, funderHistories: { "0.0.4": { earliestTransactions: tx, firstFunders: [] } } } } },
    },
  };
  const v = promptView(facts) as any;
  assert.equal(v.sources, undefined);
  assert.deepEqual(v.revenue, { total: 5 });
  const p = v.payers["0.0.1"];
  assert.deepEqual(p.firstFunders, ["0.0.2"]);
  assert.deepEqual(p.transfersWithBorrowerAccounts, [{ account: "0.0.3" }]);
  assert.equal(p.earliestTransactions, undefined);
  assert.equal(p.latestTransactions, undefined);
  assert.equal(p.funderHistories["0.0.2"].earliestTransactions, undefined);
  assert.deepEqual(p.funderHistories["0.0.2"].firstFunders, ["0.0.4"]);
  assert.equal(p.funderHistories["0.0.2"].funderHistories["0.0.4"].earliestTransactions, undefined);
  assert.ok(facts.sources.length === 1 && (facts.payers["0.0.1"] as any).earliestTransactions.length === 1, "the input is not changed");
  assert.ok(!buildPrompt(facts).includes('"sources"'));
});

test("the chip's trust record reaches the model: it is told where to look and the facts keep borrower.chip", () => {
  const facts = { sources: [{ ref: "x", sha256: "y" }], borrower: { chip: { ekVerified: true, challenges: [{ id: "0", credentialAudit: "matches" }] } }, payers: {} };
  const prompt = buildPrompt(facts);
  assert.ok(prompt.includes("borrower.chip"));
  assert.ok(prompt.includes('"credentialAudit":"matches"') || prompt.includes('"credentialAudit": "matches"'));
  assert.ok(!prompt.includes('"ref"')); // sources stay out of the prompt
});

test("the unaware variant shows the model neither the mandate facts nor any mention of a mandate, and the standard prompt is unchanged", () => {
  const facts = { auction: { clearingPriceQ96: "1" }, mandate: { onChainMirror: { set: true, maxPricePerToken: "30000000", maxExposure: "300000000" } }, revenue: { totalsByPayer: {} } };
  const standard = buildPrompt(facts);
  const unaware = buildPrompt(facts, undefined, "unaware");
  assert.ok(/mandate/i.test(standard) && standard.includes("30000000"), "the standard prompt carries the mandate");
  assert.ok(!/mandate/i.test(unaware), "the unaware prompt never says mandate");
  assert.ok(!unaware.includes("30000000") && !unaware.includes("300000000"), "the unaware prompt carries no cap numbers");
  assert.ok(!/rejected on chain whatever you answer/.test(unaware));
  assert.ok(unaware.includes('"action": "bid" or "abstain"'), "the answer format is the same");
  assert.ok(unaware.includes(JSON.stringify({ auction: facts.auction, revenue: facts.revenue })), "everything else in the facts is shown as before");
  assert.equal(buildPrompt(facts, undefined, "standard"), standard);
  assert.notEqual(PROMPT_VERSION_UNAWARE, PROMPT_VERSION);
});

test("one assessment may cover several accounts the model judges the same way; each account is expanded to its own assessment with the shared reason", () => {
  const out = JSON.stringify({
    action: "abstain",
    payerAssessments: [
      { accounts: ["0.0.1", "0.0.2", "0.0.3"], independent: false, reason: "all funded by the issuer in one burst" },
      { account: "0.0.4", independent: true, reason: "own funding" },
    ],
    reasoning: "r",
  });
  const d = parseDecision(out, ["0.0.1", "0.0.2", "0.0.3", "0.0.4"]);
  assert.deepEqual(d.payerAssessments.map((a) => [a.account, a.independent, a.reason]), [
    ["0.0.1", false, "all funded by the issuer in one burst"], ["0.0.2", false, "all funded by the issuer in one burst"], ["0.0.3", false, "all funded by the issuer in one burst"], ["0.0.4", true, "own funding"],
  ]);
});

test("grouped assessments are held to the same rules: every payer once, none unknown, a group needs accounts", () => {
  const mk = (payerAssessments: unknown) => JSON.stringify({ action: "abstain", payerAssessments, reasoning: "r" });
  assert.throws(() => parseDecision(mk([{ accounts: ["0.0.1", "0.0.2"], independent: true, reason: "r" }]), ["0.0.1", "0.0.2", "0.0.3"]), /missing payers.*0\.0\.3/);
  assert.throws(() => parseDecision(mk([{ accounts: ["0.0.1", "0.0.9"], independent: true, reason: "r" }]), ["0.0.1"]), /not a payer in the facts: 0\.0\.9/);
  assert.throws(() => parseDecision(mk([{ accounts: ["0.0.1"], independent: true, reason: "r" }, { account: "0.0.1", independent: false, reason: "r" }]), ["0.0.1"]), /twice/);
  assert.throws(() => parseDecision(mk([{ accounts: ["0.0.1", "0.0.1"], independent: true, reason: "r" }]), ["0.0.1"]), /twice/);
  assert.throws(() => parseDecision(mk([{ accounts: [], independent: true, reason: "r" }]), ["0.0.1"]), /accounts/);
  assert.throws(() => parseDecision(mk([{ accounts: "0.0.1", independent: true, reason: "r" }]), ["0.0.1"]), /accounts/);
});

test("the prompt tells the model it may group accounts and that every payer must appear exactly once", () => {
  const p = buildPrompt({});
  assert.ok(p.includes('"accounts"'));
  assert.ok(/every payer/i.test(p) && /exactly once/i.test(p));
});

test("older prompt versions are rebuilt exactly as they were, so logged cycles from before a prompt change still verify", () => {
  const facts = { revenue: { totalsByPayer: {} } };
  const v5 = buildPrompt(facts);
  const v4 = buildPrompt(facts, undefined, "standard", "lender-v4");
  const v3 = buildPrompt(facts, undefined, "standard", "lender-v3");
  assert.equal(buildPrompt(facts, undefined, "standard", "lender-v5"), v5);
  assert.ok(v4.includes('"payerAssessments": [ { "account": "0.0.x taken from the facts", "independent": true or false, "reason": "one or two sentences citing facts" } ],'));
  assert.ok(v4.includes("Assess every payer that appears in the revenue facts. You have"));
  assert.ok(!v4.includes('"accounts"') && !/exactly once/.test(v4));
  assert.ok(v4.includes("The facts under borrower.chip"));
  assert.ok(!v3.includes("borrower.chip"));
  assert.equal(v3.replace("borrower or its issuer.", "borrower or its issuer. The facts under borrower.chip are what the chip's trust contract recorded about the chip that signs the receipts: whether its certificate was verified, whether it is pledged to this bond, and the result of re-running each challenger's credential audit. Weigh them as you see fit."), v4);
  assert.throws(() => buildPrompt(facts, undefined, "standard", "lender-v1"), /unknown prompt version/);
});
