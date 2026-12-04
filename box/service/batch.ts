import type { Hex } from "viem";
import type { Ledger } from "./receipts.js";

/** What the batch job needs from the chain. The contract rebuilds the signed message from these same values. */
export interface BatchChain {
  /** What the submitting account holds, in wei as the RPC reports it. */
  submitterBalanceWei?(): Promise<bigint>;
  nextNonce(): Promise<bigint>;
  batchMessage(nonce: bigint, root: Hex, total: bigint): Promise<Hex>;
  /** Sends `servicer.settleBatch`; `ok` is false when the transaction was mined and reverted. Throws if it could not be sent or confirmed. */
  submit(root: Hex, total: bigint, signature: Hex): Promise<{ txHash: string; ok: boolean }>;
}

export interface BatchDeps {
  ledger: Ledger;
  chain: BatchChain;
  /** Signs the batch message with the receipt key held in the TPM (raw 256-byte RSASSA-PKCS1-v1_5 / SHA-256). */
  sign(message: Buffer): Promise<Buffer>;
  log(line: string): void;
}

export type BatchOutcome =
  | { status: "idle" }
  | { status: "settled"; nonce: bigint; txHash: string; receipts: number; total: bigint }
  | { status: "failed"; stage: "sign" | "submit"; error: string };

/**
 * Settles every pending receipt as one TPM-signed batch. A batch is committed to the ledger only after the chain's
 * nonce shows it was accepted, so a failure at any step leaves the receipts pending and the next call retries them.
 * The nonce is also how a submission whose confirmation was lost is told apart from one that never landed.
 */
export async function settleNext(d: BatchDeps): Promise<BatchOutcome> {
  const batch = d.ledger.nextBatch();
  if (!batch) return { status: "idle" };

  let nonce: bigint;
  let signature: Hex;
  try {
    nonce = await d.chain.nextNonce();
    const message = await d.chain.batchMessage(nonce, batch.root, batch.total);
    const sig = await d.sign(Buffer.from(message.slice(2), "hex"));
    if (sig.length !== 256) throw new Error(`expected a 256-byte signature, got ${sig.length}`);
    signature = `0x${sig.toString("hex")}`;
  } catch (e) {
    const error = (e as Error).message;
    d.log(`batch not signed: ${error}`);
    return { status: "failed", stage: "sign", error };
  }

  let txHash = "unknown";
  let failure: string | undefined;
  try {
    const r = await d.chain.submit(batch.root, batch.total, signature);
    txHash = r.txHash;
    if (!r.ok) failure = `settleBatch reverted (${r.txHash})`;
  } catch (e) {
    failure = (e as Error).message;
  }

  // The nonce is the ground truth: it moves only when the contract accepted this signature.
  const after = await d.chain.nextNonce().catch(() => nonce);
  if (after > nonce) {
    d.ledger.commitBatch({ ...batch, nonce: Number(nonce), settleTx: txHash });
    d.log(`batch ${nonce} settled: ${batch.ids.length} receipts, ${batch.total} tinybar, tx ${txHash}`);
    return { status: "settled", nonce, txHash, receipts: batch.ids.length, total: batch.total };
  }
  d.log(`batch ${nonce} not settled: ${failure ?? "the nonce did not move"}`);
  return { status: "failed", stage: "submit", error: failure ?? "the nonce did not move" };
}
