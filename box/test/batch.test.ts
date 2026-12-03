import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Hex } from "viem";
import { settleNext, type BatchChain } from "../service/batch.js";
import { Ledger, merkleRoot, type Receipt } from "../service/receipts.js";

let seq = 0;
const receipt = (amount: string): Receipt => ({
  v: 1, ts: 1_800_000_000 + seq, payer: "0.0.7", txId: `0.0.7@${1800000000 + seq++}.1`, network: "hedera:testnet",
  amountTinybar: amount, model: "m", promptSha256: "aa", outputSha256: "bb", promptTokens: 1, completionTokens: 1,
});
const newLedger = () => {
  const d = mkdtempSync(join(tmpdir(), "batch-"));
  return new Ledger(join(d, "r.ndjson"), join(d, "b.ndjson"));
};

/** A chain double: the nonce only advances when a submission is accepted, like TpmTrust. */
function fakeChain(over: Partial<{ revert: boolean; throwAfterLanding: boolean; throwBeforeLanding: boolean }> = {}) {
  const state = { nonce: 0n, submitted: [] as { root: Hex; total: bigint; signature: Hex }[], messages: [] as { nonce: bigint; root: Hex; total: bigint }[] };
  const chain: BatchChain = {
    nextNonce: async () => state.nonce,
    batchMessage: async (nonce, root, total) => { state.messages.push({ nonce, root, total }); return `0x${nonce.toString(16).padStart(2, "0")}${root.slice(2)}` as Hex; },
    submit: async (root, total, signature) => {
      state.submitted.push({ root, total, signature });
      if (over.throwBeforeLanding) throw new Error("relay refused");
      if (over.revert) return { txHash: "0xdead", ok: false };
      state.nonce++;
      if (over.throwAfterLanding) throw new Error("timeout waiting for receipt");
      return { txHash: "0xfeed", ok: true };
    },
  };
  return { chain, state };
}
const goodSigner = async () => Buffer.alloc(256, 7);

test("with no pending receipts nothing is signed or sent", async () => {
  const { chain, state } = fakeChain();
  let signed = 0;
  const out = await settleNext({ ledger: newLedger(), chain, sign: async (m) => (signed++, goodSigner()), log: () => {} });
  assert.equal(out.status, "idle");
  assert.equal(signed + state.submitted.length, 0);
});

test("a batch carries every pending receipt: the signed message, the root and the total all come from the ledger", async () => {
  const ledger = newLedger();
  const ids = [ledger.append(receipt("1000000")), ledger.append(receipt("2500000")), ledger.append(receipt("500000"))];
  const { chain, state } = fakeChain();
  let signedMessage = "";
  const out = await settleNext({ ledger, chain, sign: async (m) => { signedMessage = m.toString("hex"); return goodSigner(); }, log: () => {} });
  assert.equal(out.status, "settled");
  assert.equal(state.submitted.length, 1);
  assert.equal(state.submitted[0]!.total, 4_000_000n);
  assert.equal(state.submitted[0]!.root, merkleRoot(ids));
  assert.equal(state.messages[0]!.nonce, 0n);
  assert.equal(state.messages[0]!.total, 4_000_000n, "the signed message and the submission agree on the total");
  assert.equal(state.messages[0]!.root, merkleRoot(ids));
  assert.ok(signedMessage.endsWith(merkleRoot(ids).slice(2)), "the TPM signs the message the contract will rebuild");
  assert.equal(ledger.pending().length, 0);
});

test("receipts arriving after a settled batch go into the next batch, at the next nonce", async () => {
  const ledger = newLedger();
  ledger.append(receipt("100"));
  const { chain, state } = fakeChain();
  await settleNext({ ledger, chain, sign: goodSigner, log: () => {} });
  assert.equal((await settleNext({ ledger, chain, sign: goodSigner, log: () => {} })).status, "idle");
  ledger.append(receipt("200"));
  const out = await settleNext({ ledger, chain, sign: goodSigner, log: () => {} });
  assert.equal(out.status, "settled");
  assert.equal(state.submitted[1]!.total, 200n, "the first receipt is not counted twice");
  assert.equal(state.messages[1]!.nonce, 1n);
});

test("a failed signature sends nothing and leaves the receipts pending", async () => {
  const ledger = newLedger();
  ledger.append(receipt("100"));
  const { chain, state } = fakeChain();
  const out = await settleNext({ ledger, chain, sign: async () => { throw new Error("tpm busy"); }, log: () => {} });
  assert.deepEqual([out.status, (out as { stage?: string }).stage], ["failed", "sign"]);
  assert.equal(state.submitted.length, 0);
  assert.equal(ledger.pending().length, 1);
});

test("a signature of the wrong length is not sent", async () => {
  const ledger = newLedger();
  ledger.append(receipt("100"));
  const { chain, state } = fakeChain();
  const out = await settleNext({ ledger, chain, sign: async () => Buffer.alloc(255), log: () => {} });
  assert.equal(out.status, "failed");
  assert.equal(state.submitted.length, 0);
});

test("a reverted submission commits nothing, and the next try settles the same receipts", async () => {
  const ledger = newLedger();
  ledger.append(receipt("100"));
  const bad = fakeChain({ revert: true });
  const out = await settleNext({ ledger, chain: bad.chain, sign: goodSigner, log: () => {} });
  assert.deepEqual([out.status, (out as { stage?: string }).stage], ["failed", "submit"]);
  assert.equal(ledger.pending().length, 1);
  const good = fakeChain();
  assert.equal((await settleNext({ ledger, chain: good.chain, sign: goodSigner, log: () => {} })).status, "settled");
  assert.equal(ledger.pending().length, 0);
});

test("a submission that errors before it lands commits nothing", async () => {
  const ledger = newLedger();
  ledger.append(receipt("100"));
  const { chain } = fakeChain({ throwBeforeLanding: true });
  assert.equal((await settleNext({ ledger, chain, sign: goodSigner, log: () => {} })).status, "failed");
  assert.equal(ledger.pending().length, 1);
});

test("a submission that landed but whose receipt was lost is recognised by the nonce and committed", async () => {
  const ledger = newLedger();
  ledger.append(receipt("100"));
  const { chain } = fakeChain({ throwAfterLanding: true });
  const out = await settleNext({ ledger, chain, sign: goodSigner, log: () => {} });
  assert.equal(out.status, "settled");
  assert.equal(ledger.pending().length, 0, "so the same receipts are never signed into a second batch");
});

test("a batch persisted by one process is not pending in the next", async () => {
  const d = mkdtempSync(join(tmpdir(), "batch-"));
  const [rp, bp] = [join(d, "r.ndjson"), join(d, "b.ndjson")];
  const ledger = new Ledger(rp, bp);
  ledger.append(receipt("100"));
  await settleNext({ ledger, chain: fakeChain().chain, sign: goodSigner, log: () => {} });
  assert.equal(new Ledger(rp, bp).pending().length, 0);
  const row = JSON.parse(readFileSync(bp, "utf8").trim());
  assert.equal(row.nonce, 0);
  assert.equal(row.settleTx, "0xfeed");
  assert.equal(row.total, "100");
});
