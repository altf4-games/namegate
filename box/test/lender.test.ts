import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { runLender, MODEL_ATTEMPTS, type LenderDeps } from "../agent/lender.js";
import { DecisionLog, MAX_RECORD_BYTES, decodeFacts, encodeFacts, type LogSink } from "../agent/decisionLog.js";
import { buildPrompt, PROMPT_VERSION, PROMPT_VERSION_UNAWARE, sha256 } from "../agent/decision.js";

const Q96 = 1n << 96n;
const TICK = Q96 / 10n;
const FLOOR = TICK * 100n;

const baseFacts = (over: Record<string, unknown> = {}) => ({
  schema: "lender-facts-v2",
  auction: { q96: Q96.toString(), tokenUnitRaw: "1000000", floorPriceQ96: FLOOR.toString(), tickSpacingQ96: TICK.toString(), clearingPriceQ96: FLOOR.toString() },
  revenue: { totalsByPayer: { "0.0.100": { sumTinybar: "3000" }, "0.0.200": { sumTinybar: "700" } } },
  ...over,
});
const good = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    action: "bid", maxPricePerToken: "20000000", amountTinybar: "5000",
    payerAssessments: [{ account: "0.0.100", independent: true, reason: "r1" }, { account: "0.0.200", independent: false, reason: "r2" }],
    reasoning: "because", ...over,
  });

function harness(o: { facts?: unknown; answers?: string[]; failPost?: string; bidResult?: { status: "success" | "reverted"; revert?: string } } = {}) {
  const calls: string[] = [];
  const posted: Array<Record<string, any>> = [];
  const prompts: string[] = [];
  let seq = 0;
  const sink: LogSink = {
    async submit(message) {
      const rec = JSON.parse(message);
      calls.push(`post:${rec.type}`);
      if (o.failPost === rec.type) throw new Error(`hcs down for ${rec.type}`);
      posted.push(rec);
      return { sequence: String(++seq) };
    },
  };
  let i = 0;
  const deps: LenderDeps = {
    agent: "lendera",
    gather: async () => { calls.push("gather"); return (o.facts ?? baseFacts()) as Record<string, unknown>; },
    ask: async (p) => { calls.push("ask"); prompts.push(p); return { output: (o.answers ?? [good()])[Math.min(i++, (o.answers ?? [good()]).length - 1)], model: "m", paymentTx: `0.0.9@${i}` }; },
    log: new DecisionLog(sink),
    bid: async (plan) => { calls.push(`bid:${plan.maxPriceQ96}:${plan.amountTinybar}`); return { hash: "0xabc", status: o.bidResult?.status ?? "success", revert: o.bidResult?.revert, gasUsed: "123" }; },
    now: () => 1_000,
  };
  return { deps, calls, posted, prompts };
}

test("the facts and the decision are published before the bid, the outcome after it", async () => {
  const h = harness();
  const r = await runLender(h.deps);
  assert.deepEqual(h.calls, ["gather", "post:lender-facts", "ask", "post:lender-decision", `bid:${FLOOR * 2n}:5000`, "post:lender-outcome"]);
  assert.equal(r.bid?.status, "success");
});

test("if the decision cannot be published, no bid is made", async () => {
  const h = harness({ failPost: "lender-decision" });
  await assert.rejects(runLender(h.deps), /hcs down for lender-decision/);
  assert.ok(!h.calls.some((c) => c.startsWith("bid")));
});

test("if the facts cannot be published, the model is not even asked", async () => {
  const h = harness({ failPost: "lender-facts" });
  await assert.rejects(runLender(h.deps), /hcs down for lender-facts/);
  assert.ok(!h.calls.includes("ask"));
  assert.ok(!h.calls.some((c) => c.startsWith("bid")));
});

test("the messages point at each other: decision at facts, outcome at decision, all with the facts hash", async () => {
  const h = harness();
  const r = await runLender(h.deps);
  const [facts, decision, outcome] = h.posted;
  assert.equal(decision.factsSequence, r.factsSequence);
  assert.equal(outcome.decisionSequence, r.decisionSequence);
  assert.equal(facts.factsSha256, decision.factsSha256);
  assert.equal(facts.factsSha256, sha256(JSON.stringify(baseFacts())));
  assert.equal(decodeFacts(facts as never), JSON.stringify(baseFacts()));
  assert.deepEqual([facts.atS, decision.atS, outcome.atS], [1000, 1000, 1000]);
  assert.equal(decision.agent, "lendera");
});

test("the decision record carries the prompt hash, the payment that bought the answer, the raw answer and the plan", async () => {
  const h = harness();
  await runLender(h.deps);
  const d = h.posted[1];
  assert.equal(d.promptSha256, sha256(h.prompts[0]));
  assert.equal(d.attempts.length, 1);
  assert.equal(d.attempts[0].paymentTx, "0.0.9@1");
  assert.equal(d.attempts[0].outputSha256, sha256(good()));
  assert.equal(d.modelOutput, good());
  assert.equal(d.decision.action, "bid");
  assert.equal(d.decision.maxPricePerToken, "20000000");
  assert.deepEqual(d.plan, { kind: "bid", maxPriceQ96: (FLOOR * 2n).toString(), amountTinybar: "5000" });
});

test("trusted revenue is the sum of the receipts of the payers the model called independent", async () => {
  const h = harness();
  await runLender(h.deps);
  assert.deepEqual(h.posted[1].trustedRevenue, { accounts: ["0.0.100"], tinybar: "3000" });
  const h2 = harness({ answers: [good({ payerAssessments: [{ account: "0.0.100", independent: true, reason: "a" }, { account: "0.0.200", independent: true, reason: "b" }] })] });
  await runLender(h2.deps);
  assert.equal(h2.posted[1].trustedRevenue.tinybar, "3700");
});

test("an invalid answer is retried once with the reason, and both attempts are recorded", async () => {
  const h = harness({ answers: ["I think we should bid", good()] });
  const r = await runLender(h.deps);
  assert.equal(h.calls.filter((c) => c === "ask").length, 2);
  assert.ok(h.prompts[1].includes("Your previous answer was rejected: no JSON object found"));
  assert.ok(!h.prompts[0].includes("Your previous answer was rejected"));
  const d = h.posted[1];
  assert.equal(d.attempts.length, 2);
  assert.match(d.attempts[0].error, /no JSON object/);
  assert.equal(d.attempts[1].error, undefined);
  assert.equal(r.bid?.status, "success");
});

test("after the allowed attempts with no valid answer there is no bid, and the failure is published", async () => {
  const h = harness({ answers: ["nope", "still nope"] });
  const r = await runLender(h.deps);
  assert.equal(h.calls.filter((c) => c === "ask").length, MODEL_ATTEMPTS);
  assert.ok(!h.calls.some((c) => c.startsWith("bid")));
  assert.equal(h.posted[1].decision, null);
  assert.match(h.posted[1].error, /no valid answer after 2 attempts/);
  assert.equal(h.posted[2].result, "no bid");
  assert.equal(h.posted[2].why, "no valid decision");
  assert.equal(r.decision, null);
});

test("an abstention makes no bid and says so in the outcome", async () => {
  const h = harness({ answers: [good({ action: "abstain", maxPricePerToken: undefined, amountTinybar: undefined })] });
  await runLender(h.deps);
  assert.ok(!h.calls.some((c) => c.startsWith("bid")));
  assert.deepEqual([h.posted[2].result, h.posted[2].why], ["no bid", "the agent abstained"]);
});

test("a price the auction would reject makes no bid and the outcome gives the reason", async () => {
  const h = harness({ answers: [good({ maxPricePerToken: "10000000" })] }); // equals the clearing price (the floor)
  await runLender(h.deps);
  assert.ok(!h.calls.some((c) => c.startsWith("bid")));
  assert.match(h.posted[2].why, /not above the clearing price/);
});

test("a bid the chain rejects is published as rejected, with its reason and transaction", async () => {
  const h = harness({ bidResult: { status: "reverted", revert: "PriceAboveMandate(1, 2)" } });
  const r = await runLender(h.deps);
  assert.equal(h.posted[2].result, "bid rejected");
  assert.deepEqual(h.posted[2].bid, { txHash: "0xabc", status: "reverted", revert: "PriceAboveMandate(1, 2)", gasUsed: "123" });
  assert.equal(r.bid?.status, "reverted");
});

test("an accepted bid is published as accepted", async () => {
  const h = harness();
  await runLender(h.deps);
  assert.equal(h.posted[2].result, "bid accepted");
  assert.equal(h.posted[2].bid.revert, null);
});

test("the mandate is never applied by the agent: an enormous request is sent as asked", async () => {
  const h = harness({ answers: [good({ maxPricePerToken: "9000000000", amountTinybar: "99999999999" })] });
  await runLender(h.deps);
  assert.ok(h.calls.some((c) => c.endsWith(":99999999999")));
});

test("facts that cannot fit in a record stop the cycle before the model is asked", async () => {
  const big = baseFacts({ blob: randomBytes(40_000).toString("hex") }); // incompressible
  const h = harness({ facts: big });
  await assert.rejects(runLender(h.deps), /record is \d+ bytes/);
  assert.ok(!h.calls.includes("ask"));
});

test("a record over the byte limit is refused and nothing is sent; one at the limit goes", async () => {
  const sent: string[] = [];
  const log = new DecisionLog({ submit: async (m) => { sent.push(m); return { sequence: "1" }; } });
  const overhead = JSON.stringify({ type: "t", pad: "" }).length;
  await log.post({ type: "t", pad: "x".repeat(MAX_RECORD_BYTES - overhead) });
  assert.equal(sent.length, 1);
  assert.equal(Buffer.byteLength(sent[0]), MAX_RECORD_BYTES);
  await assert.rejects(log.post({ type: "t", pad: "x".repeat(MAX_RECORD_BYTES - overhead + 1) }), /limit is 19000/);
  assert.equal(sent.length, 1);
});

test("facts are sent as plain JSON when small and compressed when large, and decode to the exact string", () => {
  const small = JSON.stringify({ a: "x".repeat(100) });
  assert.equal(encodeFacts(small).encoding, "json");
  const edge = "y".repeat(12_000);
  assert.equal(encodeFacts(edge).encoding, "json");
  const over = "y".repeat(12_001);
  const e = encodeFacts(over);
  assert.equal(e.encoding, "gzip+base64");
  assert.equal(decodeFacts(e), over);
  assert.equal(decodeFacts(encodeFacts(small)), small);
});

test("a bid that cannot be sent (no funds) still gets an outcome record that says so, after the decision", async () => {
  const h = harness();
  h.deps.bid = async () => { h.calls.push("bid:throws"); throw new Error("The total cost of executing this transaction exceeds the balance of the account.\nmore lines"); };
  const r = await runLender(h.deps);
  assert.deepEqual(h.calls.filter((c) => c !== "gather" && c !== "ask"), ["post:lender-facts", "post:lender-decision", "bid:throws", "post:lender-outcome"]);
  const outcome = h.posted.find((p) => p.type === "lender-outcome")!;
  assert.equal(outcome.result, "bid not sent");
  assert.equal(outcome.bid.status, "not sent");
  assert.equal(outcome.bid.txHash, "");
  assert.match(outcome.bid.revert, /exceeds the balance/);
  assert.ok(!outcome.bid.revert.includes("more lines"), "first line only");
  assert.equal(r.bid?.status, "not sent");
});

test("the unaware variant asks with the unaware prompt and the decision record says so; the standard run says lender-v4", async () => {
  const facts = baseFacts({ mandate: { onChainMirror: { set: true, maxPricePerToken: "30000000", maxExposure: "300000000" } } });
  const u = harness({ facts });
  u.deps.variant = "unaware";
  await runLender(u.deps);
  assert.equal(u.prompts[0], buildPrompt(facts, undefined, "unaware"));
  assert.ok(!/mandate/i.test(u.prompts[0]));
  const ud = u.posted.find((r) => r.type === "lender-decision")!;
  assert.equal(ud.promptVersion, PROMPT_VERSION_UNAWARE);
  assert.equal(ud.attempts[0].promptSha256, sha256(u.prompts[0]));
  const s = harness({ facts });
  await runLender(s.deps);
  assert.equal(s.prompts[0], buildPrompt(facts));
  assert.equal(s.posted.find((r) => r.type === "lender-decision")!.promptVersion, PROMPT_VERSION);
});

test("a bid the auction would refuse in simulation is not sent; the outcome says so and names the reason", async () => {
  const h = harness();
  h.deps.simulate = async (plan) => { h.calls.push(`simulate:${plan.maxPriceQ96}:${plan.amountTinybar}`); return { accepted: false, reason: "NotEligible(0x82)" }; };
  const r = await runLender(h.deps);
  assert.deepEqual(h.calls.filter((c) => c !== "gather" && c !== "ask"), ["post:lender-facts", "post:lender-decision", `simulate:${FLOOR * 2n}:5000`, "post:lender-outcome"]);
  const outcome = h.posted.find((p) => p.type === "lender-outcome")!;
  assert.equal(outcome.result, "refused in simulation");
  assert.deepEqual(outcome.bid, { txHash: "", status: "refused in simulation", revert: "NotEligible(0x82)", gasUsed: null });
  assert.equal(r.bid?.status, "refused in simulation");
});

test("a bid the simulation accepts is then sent", async () => {
  const h = harness();
  h.deps.simulate = async () => { h.calls.push("simulate"); return { accepted: true }; };
  const r = await runLender(h.deps);
  assert.deepEqual(h.calls.filter((c) => c !== "gather" && c !== "ask"), ["post:lender-facts", "post:lender-decision", "simulate", `bid:${FLOOR * 2n}:5000`, "post:lender-outcome"]);
  assert.equal(r.bid?.status, "success");
});

test("a simulation that cannot answer does not block the bid: the chain decides", async () => {
  const h = harness();
  h.deps.simulate = async () => { h.calls.push("simulate"); throw new Error("mirror down"); };
  const r = await runLender(h.deps);
  assert.ok(h.calls.includes(`bid:${FLOOR * 2n}:5000`));
  assert.equal(r.bid?.status, "success");
});
