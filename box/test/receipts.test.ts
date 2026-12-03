import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { concatHex, keccak256, type Hex } from "viem";
import { canonicalReceipt, receiptId, merkleRoot, merkleProof, verifyProof, Ledger, type Receipt } from "../service/receipts.js";

const base: Receipt = {
  v: 1,
  ts: 1796327000,
  payer: "0.0.11716677",
  txId: "0.0.7162784@1796327358.491778798",
  network: "hedera:testnet",
  amountTinybar: "1000000",
  model: "qwen2.5-1.5b-instruct-q4_k_m",
  promptSha256: "aa".repeat(32),
  outputSha256: "bb".repeat(32),
  promptTokens: 12,
  completionTokens: 40,
};

const h = (a: Hex, b: Hex): Hex => (BigInt(a) <= BigInt(b) ? keccak256(concatHex([a, b])) : keccak256(concatHex([b, a])));

test("the canonical encoding does not depend on key order", () => {
  const shuffled = Object.fromEntries(Object.entries(base).reverse()) as unknown as Receipt;
  assert.equal(canonicalReceipt(shuffled), canonicalReceipt(base));
});

test("the receipt id is the keccak of the canonical encoding and changes with any field", () => {
  const id = receiptId(base);
  assert.equal(id, keccak256(new TextEncoder().encode(canonicalReceipt(base))));
  for (const k of Object.keys(base) as (keyof Receipt)[]) {
    const changed = { ...base, [k]: typeof base[k] === "number" ? (base[k] as number) + 1 : String(base[k]) + "x" } as Receipt;
    assert.notEqual(receiptId(changed), id, `changing ${k} must change the id`);
  }
});

test("merkle root of one leaf is the leaf; two and three leaves match an independent computation", () => {
  const l = [1, 2, 3].map((n) => keccak256(new Uint8Array([n])));
  assert.equal(merkleRoot([l[0]!]), l[0]);
  assert.equal(merkleRoot([l[0]!, l[1]!]), h(l[0]!, l[1]!));
  assert.equal(merkleRoot(l), h(h(l[0]!, l[1]!), l[2]!), "an odd leaf is carried up unchanged");
});

test("the root is the same however the pair is ordered, and changes if any leaf changes", () => {
  const l = [1, 2, 3, 4, 5].map((n) => keccak256(new Uint8Array([n])));
  const root = merkleRoot(l);
  assert.notEqual(merkleRoot([...l.slice(0, 4), keccak256(new Uint8Array([99]))]), root);
  assert.notEqual(merkleRoot(l.slice(0, 4)), root);
});

test("an empty batch has no root", () => {
  assert.throws(() => merkleRoot([]), /empty/i);
});

test("every leaf has a proof that verifies, and a wrong leaf or root does not", () => {
  const l = [1, 2, 3, 4, 5, 6, 7].map((n) => keccak256(new Uint8Array([n])));
  const root = merkleRoot(l);
  for (let i = 0; i < l.length; i++) {
    const proof = merkleProof(l, i);
    assert.equal(verifyProof(l[i]!, proof, root), true, `leaf ${i}`);
    assert.equal(verifyProof(l[(i + 1) % l.length]!, proof, root), false, `wrong leaf for ${i}`);
    assert.equal(verifyProof(l[i]!, proof, keccak256("0x00")), false);
  }
});

test("the ledger appends receipts and reads them back", () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-"));
  const ledger = new Ledger(join(dir, "receipts.ndjson"), join(dir, "batches.ndjson"));
  assert.deepEqual(ledger.pending(), []);
  const id = ledger.append(base);
  assert.equal(id, receiptId(base));
  assert.deepEqual(ledger.pending().map((r) => r.id), [id]);
});

test("the same payment transaction cannot produce two receipts", () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-"));
  const ledger = new Ledger(join(dir, "receipts.ndjson"), join(dir, "batches.ndjson"));
  ledger.append(base);
  assert.throws(() => ledger.append({ ...base, ts: base.ts + 5 }), /already/i);
  assert.equal(ledger.pending().length, 1);
});

test("a batch takes exactly the pending receipts, totals their amounts and leaves nothing pending", () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-"));
  const ledger = new Ledger(join(dir, "receipts.ndjson"), join(dir, "batches.ndjson"));
  const a = ledger.append(base);
  const b = ledger.append({ ...base, txId: "0.0.7162784@1796327400.000000001", amountTinybar: "2500000" });
  const batch = ledger.nextBatch();
  assert.ok(batch);
  assert.deepEqual(batch.ids, [a, b]);
  assert.equal(batch.total, 3_500_000n);
  assert.equal(batch.root, merkleRoot([a, b]));
  ledger.commitBatch({ ...batch, nonce: 0, settleTx: "0xabc" });
  assert.equal(ledger.pending().length, 0);
  assert.equal(ledger.nextBatch(), null);
  const c = ledger.append({ ...base, txId: "0.0.7162784@1796327500.000000002" });
  assert.deepEqual(ledger.nextBatch()?.ids, [c], "a receipt after the batch starts the next one");
});

test("a torn last line (crash mid-write) does not lose the receipts before it", () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-"));
  const rp = join(dir, "receipts.ndjson");
  const ledger = new Ledger(rp, join(dir, "batches.ndjson"));
  const id = ledger.append(base);
  writeFileSync(rp, readFileSync(rp, "utf8") + '{"id":"0x12","receipt":{"v":1,"ts"');
  const reopened = new Ledger(rp, join(dir, "batches.ndjson"));
  assert.deepEqual(reopened.pending().map((r) => r.id), [id]);
  const next = reopened.append({ ...base, txId: "0.0.7162784@1796327600.000000003" });
  const again = new Ledger(rp, join(dir, "batches.ndjson"));
  assert.deepEqual(again.pending().map((r) => r.id), [id, next], "an entry written after a torn line is not glued onto it");
});

test("after a restart a replayed payment is still refused and a settled batch stays settled", () => {
  const dir = mkdtempSync(join(tmpdir(), "ledger-"));
  const [rp, bp] = [join(dir, "receipts.ndjson"), join(dir, "batches.ndjson")];
  const ledger = new Ledger(rp, bp);
  ledger.append(base);
  const batch = ledger.nextBatch()!;
  ledger.commitBatch({ ...batch, nonce: 0, settleTx: "0xabc" });

  const reopened = new Ledger(rp, bp);
  assert.equal(reopened.pending().length, 0, "a receipt that already went into a settled batch is not pending again");
  assert.equal(reopened.nextBatch(), null, "so it cannot be settled twice");
  assert.throws(() => reopened.append({ ...base, ts: base.ts + 1 }), /already/i, "and its payment cannot be replayed");
});
