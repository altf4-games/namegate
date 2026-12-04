import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, appendFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger, type Receipt } from "../service/receipts.js";
import { HcsPublisher, ledgerEvents, HCS_MESSAGE_LIMIT, type HcsSink } from "../service/hcs.js";

const receipt = (n: number): Receipt => ({
  v: 1, ts: 1_800_000_000 + n, payer: "0.0.11716677", txId: `0.0.7162784@1796328933.${String(n).padStart(9, "0")}`, network: "hedera:testnet",
  amountTinybar: "1000000", model: "qwen2.5-1.5b-instruct-q4_k_m", promptSha256: "a".repeat(64), outputSha256: "b".repeat(64), promptTokens: 12, completionTokens: 40,
});
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "hcs-"));
  return { dir, ledger: new Ledger(join(dir, "r.ndjson"), join(dir, "b.ndjson")), posted: join(dir, "posted.ndjson") };
};
class Recorder implements HcsSink {
  messages: string[] = [];
  failFrom = Infinity;
  /** Call numbers (0-based) that throw once, so a later call can succeed after an earlier one failed. */
  failCalls = new Set<number>();
  calls = 0;
  async submit(m: string) {
    const call = this.calls++;
    if (this.failCalls.has(call)) throw new Error("one failed call");
    if (this.messages.length >= this.failFrom) throw new Error("topic unavailable");
    this.messages.push(m);
    return { sequence: String(this.messages.length) };
  }
}

test("a receipt becomes a revenue event carrying hashes, never the prompt or the answer", () => {
  const { ledger } = fresh();
  const id = ledger.append(receipt(1));
  const [e] = ledgerEvents(ledger);
  const m = JSON.parse(e.message);
  assert.equal(e.key, `rev:${id}`);
  assert.equal(m.type, "revenue");
  assert.equal(m.receiptId, id);
  assert.equal(m.amountTinybar, "1000000");
  assert.equal(m.paymentTx, receipt(1).txId);
  assert.equal(m.promptSha256, "a".repeat(64));
  assert.ok(!("prompt" in m) && !("output" in m));
});

test("a settled batch becomes a batch event with its root, total, count and settle transaction", () => {
  const { ledger } = fresh();
  ledger.append(receipt(1));
  ledger.append(receipt(2));
  const b = ledger.nextBatch()!;
  ledger.commitBatch({ ...b, nonce: 7, settleTx: "0xabc" });
  const events = ledgerEvents(ledger, "0xservicer");
  const batch = JSON.parse(events.find((e) => e.key === "batch:7")!.message);
  assert.deepEqual([batch.root, batch.totalTinybar, batch.receipts, batch.settleTx, batch.servicer], [b.root, "2000000", 2, "0xabc", "0xservicer"]);
});

test("every message fits one HCS message", () => {
  const { ledger } = fresh();
  for (let i = 0; i < 3; i++) ledger.append(receipt(i));
  ledger.commitBatch({ ...ledger.nextBatch()!, nonce: 0, settleTx: "0x" + "f".repeat(64) });
  for (const e of ledgerEvents(ledger, "0x" + "1".repeat(40))) assert.ok(Buffer.byteLength(e.message) <= HCS_MESSAGE_LIMIT, e.key);
});

test("events are posted once, in order, and a second pass posts nothing", async () => {
  const { ledger, posted } = fresh();
  ledger.append(receipt(1));
  ledger.append(receipt(2));
  const sink = new Recorder();
  const p = new HcsPublisher(sink, posted);
  assert.equal(await p.publishPending(ledgerEvents(ledger)), 2);
  assert.equal(await p.publishPending(ledgerEvents(ledger)), 0);
  assert.equal(sink.messages.length, 2);
  assert.equal(JSON.parse(sink.messages[0]).at < JSON.parse(sink.messages[1]).at, true);
});

test("a restart does not post again what was already posted", async () => {
  const { ledger, posted } = fresh();
  ledger.append(receipt(1));
  const sink = new Recorder();
  await new HcsPublisher(sink, posted).publishPending(ledgerEvents(ledger));
  ledger.append(receipt(2));
  const again = new HcsPublisher(sink, posted); // new instance reads the file
  assert.equal(again.postedCount(), 1);
  assert.equal(await again.publishPending(ledgerEvents(ledger)), 1);
  assert.equal(sink.messages.length, 2);
});

test("a failure stops the run so no later entry overtakes an earlier one, and the next call resumes", async () => {
  const { ledger, posted } = fresh();
  for (let i = 1; i <= 3; i++) ledger.append(receipt(i));
  const sink = new Recorder();
  sink.failFrom = 1;
  const p = new HcsPublisher(sink, posted);
  assert.equal(await p.publishPending(ledgerEvents(ledger)), 1);
  assert.equal(sink.messages.length, 1);
  sink.failFrom = Infinity;
  assert.equal(await p.publishPending(ledgerEvents(ledger)), 2);
  assert.deepEqual(sink.messages.map((m) => JSON.parse(m).at), [1_800_000_001, 1_800_000_002, 1_800_000_003]);
});

test("a torn last line in the posted file does not lose earlier entries or glue onto the next", async () => {
  const { ledger, posted } = fresh();
  ledger.append(receipt(1));
  const sink = new Recorder();
  await new HcsPublisher(sink, posted).publishPending(ledgerEvents(ledger));
  appendFileSync(posted, '{"key":"rev:0xtorn'); // crash mid-write, no newline
  ledger.append(receipt(2));
  const p = new HcsPublisher(sink, posted);
  assert.equal(p.postedCount(), 1);
  await p.publishPending(ledgerEvents(ledger));
  const lines = readFileSync(posted, "utf8").trim().split("\n");
  assert.equal(lines.length, 3);
  assert.doesNotThrow(() => JSON.parse(lines[2]));
});

test("an oversize message is refused, not split", async () => {
  const { posted } = fresh();
  const p = new HcsPublisher(new Recorder(), posted);
  await assert.rejects(() => p.publishPending([{ key: "x", message: "y".repeat(HCS_MESSAGE_LIMIT + 1) }]), /over the 1024-byte/);
});

test("a heartbeat carries the time and the backlog and is not tracked", async () => {
  const { posted } = fresh();
  const sink = new Recorder();
  const p = new HcsPublisher(sink, posted);
  await p.heartbeat({ pendingReceipts: 3, lastBatchNonce: 4 });
  await p.heartbeat({ pendingReceipts: 3, lastBatchNonce: 4 });
  assert.equal(sink.messages.length, 2);
  const m = JSON.parse(sink.messages[0]);
  assert.deepEqual([m.type, m.pendingReceipts, m.lastBatchNonce], ["heartbeat", 3, 4]);
  assert.ok(Math.abs(m.at - Date.now() / 1000) < 5);
  assert.equal(p.postedCount(), 0);
});

test("a heartbeat carries the settlement status when given one, and none when not", async () => {
  const sink = new Recorder();
  const p = new HcsPublisher(sink, fresh().posted);
  const settlement = { failedAttempts: 2, lastError: "boom", lastSettledAtS: 7, submitterBalanceTinybar: "62975804" };
  await p.heartbeat({ pendingReceipts: 3, lastBatchNonce: 4, settlement });
  await p.heartbeat({ pendingReceipts: 3, lastBatchNonce: 4 });
  assert.deepEqual(JSON.parse(sink.messages[0]).settlement, settlement);
  assert.equal("settlement" in JSON.parse(sink.messages[1]), false);
});

test("when one entry fails and the next would succeed, the later entry still waits behind the failed one", async () => {
  const { ledger, posted } = fresh();
  for (let i = 1; i <= 3; i++) ledger.append(receipt(i));
  const sink = new Recorder();
  sink.failCalls.add(1); // the second submit throws, the third would work
  const p = new HcsPublisher(sink, posted);
  assert.equal(await p.publishPending(ledgerEvents(ledger)), 1);
  assert.equal(sink.messages.length, 1, "the third entry must not overtake the failed second");
  assert.equal(await p.publishPending(ledgerEvents(ledger)), 2);
  assert.deepEqual(sink.messages.map((m) => JSON.parse(m).at), [1_800_000_001, 1_800_000_002, 1_800_000_003]);
});
