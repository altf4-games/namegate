import { test } from "node:test";
import assert from "node:assert/strict";
import { nanos, reassemble, verifyCycle, type Record_, type TopicMessage } from "../agent/verify.js";
import { runLender } from "../agent/lender.js";
import { DecisionLog } from "../agent/decisionLog.js";

const Q96 = 1n << 96n;
const TICK = Q96 / 10n;
const FLOOR = TICK * 100n;
const facts = {
  schema: "lender-facts-v2",
  auction: { q96: Q96.toString(), tokenUnitRaw: "1000000", floorPriceQ96: FLOOR.toString(), tickSpacingQ96: TICK.toString(), clearingPriceQ96: FLOOR.toString() },
  revenue: { totalsByPayer: { "0.0.100": { sumTinybar: "3000" }, "0.0.200": { sumTinybar: "700" } } },
  filler: "z".repeat(5000),
};
const answer = JSON.stringify({
  action: "bid", maxPricePerToken: "20000000", amountTinybar: "5000",
  payerAssessments: [{ account: "0.0.100", independent: true, reason: "r1" }, { account: "0.0.200", independent: false, reason: "r2" }], reasoning: "because",
});

/** Runs a real cycle and returns the published messages as a mirror node would list them, chunked at 1000 characters. */
async function publish(answers: string[] = [answer], variant?: "unaware") {
  const topic: TopicMessage[] = [];
  let seq = 0;
  let clock = 1_796_000_000_000_000_000n;
  const sink = {
    async submit(message: string) {
      const first = seq + 1;
      const parts = message.match(/[\s\S]{1,1000}/g) ?? [""];
      const tx = { account_id: "0.0.50", transaction_valid_start: `${first}.1` };
      parts.forEach((p, i) => {
        seq += 1;
        clock += 1_000_000_000n;
        topic.push({ sequence_number: seq, consensus_timestamp: `${clock / 1_000_000_000n}.${(clock % 1_000_000_000n).toString().padStart(9, "0")}`, message: Buffer.from(p).toString("base64"), chunk_info: parts.length > 1 ? { initial_transaction_id: tx, number: i + 1, total: parts.length } : null });
      });
      return { sequence: String(first) };
    },
  };
  let a = 0;
  const run = await runLender({
    agent: "lendera", variant, gather: async () => facts as never, log: new DecisionLog(sink), now: () => 5,
    ask: async () => ({ output: answers[Math.min(a++, answers.length - 1)], model: "m", paymentTx: "0.0.9@1.1" }),
    bid: async () => ({ hash: "0xabcdef0123456789", status: "success", gasUsed: "1" }),
  });
  const recs = reassemble(topic);
  return { topic, recs, run, lastTs: topic[topic.length - 1].consensus_timestamp };
}
const later = (ts: string) => `${Number(ts.split(".")[0]) + 5}.000000000`;

test("chunks of one message are joined in order, incomplete messages are skipped, unreadable ones too", () => {
  const msg = JSON.stringify({ hello: "x".repeat(2500) });
  const parts = msg.match(/[\s\S]{1,1000}/g)!;
  const tx = { account_id: "0.0.1", transaction_valid_start: "9.9" };
  const ms: TopicMessage[] = parts.map((p, i) => ({ sequence_number: 10 + i, consensus_timestamp: `100.${i}`, message: Buffer.from(p).toString("base64"), chunk_info: { initial_transaction_id: tx, number: i + 1, total: parts.length } }));
  const shuffled = [ms[2], ms[0], ms[1]];
  const r = reassemble(shuffled);
  assert.equal(r.length, 1);
  assert.equal(r[0].firstSequence, 10);
  assert.equal(r[0].consensusTimestamp, "100.2");
  assert.equal(r[0].body.hello.length, 2500);
  assert.equal(reassemble(ms.slice(0, 2)).length, 0); // a chunk missing
  const lone: TopicMessage = { sequence_number: 60, consensus_timestamp: "3.0", message: Buffer.from('{"a":1}').toString("base64"), chunk_info: { initial_transaction_id: tx, number: 1, total: 2 } };
  assert.equal(reassemble([lone]).length, 0); // the first of two chunks happens to be valid JSON on its own
  const single: TopicMessage = { sequence_number: 50, consensus_timestamp: "1.0", message: Buffer.from("{\"a\":1}").toString("base64") };
  const junk: TopicMessage = { sequence_number: 51, consensus_timestamp: "2.0", message: Buffer.from("nope").toString("base64") };
  assert.deepEqual(reassemble([junk, single]).map((x) => x.body), [{ a: 1 }]);
});

test("two messages with interleaved chunks are kept apart by their initial transaction", () => {
  const mk = (txs: string, m: string, n: number, total: number, seq: number): TopicMessage => ({ sequence_number: seq, consensus_timestamp: `${seq}.0`, message: Buffer.from(m).toString("base64"), chunk_info: { initial_transaction_id: { account_id: "0.0.1", transaction_valid_start: txs }, number: n, total } });
  const r = reassemble([mk("a", '{"k":', 1, 2, 1), mk("b", '{"k":', 1, 2, 2), mk("a", '"A"}', 2, 2, 3), mk("b", '"B"}', 2, 2, 4)]);
  assert.deepEqual(r.map((x) => x.body.k), ["A", "B"]);
});

test("nanos compares consensus timestamps exactly, including short fractions", () => {
  assert.ok(nanos("10.5") === 10_500_000_000n);
  assert.ok(nanos("10.000000001") > nanos("10"));
  assert.ok(nanos("9.999999999") < nanos("10.0"));
});

test("an honest published cycle passes every check", async () => {
  const { recs, lastTs } = await publish();
  const [facts_, decision, outcome] = recs;
  const checks = verifyCycle({ facts: facts_, decision, outcome, bidConsensusTimestamp: later(lastTs) });
  for (const c of checks) assert.ok(c.ok, `${c.name}: ${c.detail}`);
  assert.ok(checks.length >= 9);
});

test("a cycle that needed a retry still verifies (the final prompt carries the rejection)", async () => {
  const { recs, lastTs } = await publish(["no json at all", answer]);
  const [facts_, decision, outcome] = recs;
  for (const c of verifyCycle({ facts: facts_, decision, outcome, bidConsensusTimestamp: later(lastTs) })) assert.ok(c.ok, `${c.name}: ${c.detail}`);
});

const failing = (cs: ReturnType<typeof verifyCycle>) => cs.filter((c) => !c.ok).map((c) => c.name);

test("a bid that reached consensus before the decision is caught", async () => {
  const { recs } = await publish();
  const [f, d, o] = recs;
  const early = `${Number(d.consensusTimestamp.split(".")[0]) - 1}.000000000`;
  assert.deepEqual(failing(verifyCycle({ facts: f, decision: d, outcome: o, bidConsensusTimestamp: early })), ["decision reached consensus before the bid transaction"]);
  const equal = d.consensusTimestamp;
  assert.deepEqual(failing(verifyCycle({ facts: f, decision: d, outcome: o, bidConsensusTimestamp: equal })), ["decision reached consensus before the bid transaction"]);
});

test("a missing bid time fails rather than passing", async () => {
  const { recs } = await publish();
  assert.deepEqual(failing(verifyCycle({ facts: recs[0], decision: recs[1], outcome: recs[2] })), ["decision reached consensus before the bid transaction"]);
});

test("altered facts, a changed prompt hash, a doctored decision, plan or trusted revenue are each caught", async () => {
  const fresh = async () => { const p = await publish(); return { f: structuredClone(p.recs[0]), d: structuredClone(p.recs[1]), o: p.recs[2], t: later(p.lastTs) }; };
  let x = await fresh();
  x.f.body.payload = String(x.f.body.payload).replace("lender-facts-v2", "lender-facts-v3");
  assert.ok(failing(verifyCycle({ facts: x.f, decision: x.d, outcome: x.o, bidConsensusTimestamp: x.t })).includes("facts hash matches the facts message"));
  x = await fresh();
  x.d.body.attempts[0].promptSha256 = "0".repeat(64);
  assert.ok(failing(verifyCycle({ facts: x.f, decision: x.d, outcome: x.o, bidConsensusTimestamp: x.t })).includes("prompt hash matches the prompt rebuilt from the facts"));
  x = await fresh();
  x.d.body.decision.reasoning = "something else";
  assert.ok(failing(verifyCycle({ facts: x.f, decision: x.d, outcome: x.o, bidConsensusTimestamp: x.t })).includes("logged decision equals the parse of the logged model answer"));
  x = await fresh();
  x.d.body.plan.amountTinybar = "999999";
  assert.ok(failing(verifyCycle({ facts: x.f, decision: x.d, outcome: x.o, bidConsensusTimestamp: x.t })).includes("plan equals the bid recomputed from the decision and the facts"));
  x = await fresh();
  x.d.body.trustedRevenue.tinybar = "1";
  assert.ok(failing(verifyCycle({ facts: x.f, decision: x.d, outcome: x.o, bidConsensusTimestamp: x.t })).includes("trusted revenue equals the sum over payers called independent"));
  x = await fresh();
  x.d.body.factsSha256 = "0".repeat(64);
  assert.ok(failing(verifyCycle({ facts: x.f, decision: x.d, outcome: x.o, bidConsensusTimestamp: x.t })).includes("decision refers to the same facts"));
  x = await fresh();
  x.d.body.factsSequence = "999";
  assert.ok(failing(verifyCycle({ facts: x.f, decision: x.d, outcome: x.o, bidConsensusTimestamp: x.t })).includes("decision refers to the same facts"));
});

test("an outcome that points at some other decision is caught", async () => {
  const { recs, lastTs } = await publish();
  const o = structuredClone(recs[2]);
  o.body.decisionSequence = "42";
  assert.deepEqual(failing(verifyCycle({ facts: recs[0], decision: recs[1], outcome: o, bidConsensusTimestamp: later(lastTs) })), ["outcome points at this decision"]);
});

test("facts published after the decision are caught", async () => {
  const { recs, lastTs } = await publish();
  const f: Record_ = { ...recs[0], consensusTimestamp: lastTs };
  const same: Record_ = { ...recs[0], consensusTimestamp: recs[1].consensusTimestamp };
  assert.ok(failing(verifyCycle({ facts: same, decision: recs[1], outcome: recs[2], bidConsensusTimestamp: later(lastTs) })).includes("facts reached consensus before the decision"));
  assert.ok(failing(verifyCycle({ facts: f, decision: recs[1], outcome: recs[2], bidConsensusTimestamp: later(lastTs) })).includes("facts reached consensus before the decision"));
});

test("a cycle with no bid has nothing to order against the decision and still verifies", async () => {
  const { recs } = await publish([JSON.stringify({ action: "abstain", payerAssessments: [{ account: "0.0.100", independent: false, reason: "a" }, { account: "0.0.200", independent: false, reason: "b" }], reasoning: "no" })]);
  const checks = verifyCycle({ facts: recs[0], decision: recs[1], outcome: recs[2] });
  for (const c of checks) assert.ok(c.ok, `${c.name}: ${c.detail}`);
  assert.ok(!checks.some((c) => c.name.includes("bid transaction")));
});

test("an outcome whose bid was never sent has no transaction to order against and still verifies", async () => {
  const { recs } = await publish();
  const o = structuredClone(recs[2]);
  o.body.bid = { txHash: "", status: "not sent", revert: "no funds", gasUsed: null };
  const checks = verifyCycle({ facts: recs[0], decision: recs[1], outcome: o });
  for (const c of checks) assert.ok(c.ok, `${c.name}: ${c.detail}`);
  assert.ok(!checks.some((c) => c.name.includes("bid transaction")));
});

test("a cycle run with the unaware prompt verifies, and a verifier that rebuilds the standard prompt would not", async () => {
  const { recs, lastTs } = await publish([answer], "unaware");
  const [facts_, decision, outcome] = recs;
  for (const c of verifyCycle({ facts: facts_, decision, outcome, bidConsensusTimestamp: later(lastTs) })) assert.ok(c.ok, `${c.name}: ${c.detail}`);
  const lied = structuredClone(decision);
  (lied.body as Record<string, unknown>).promptVersion = "lender-v4";
  assert.ok(failing(verifyCycle({ facts: facts_, decision: lied, outcome, bidConsensusTimestamp: later(lastTs) })).includes("prompt hash matches the prompt rebuilt from the facts"));
});
