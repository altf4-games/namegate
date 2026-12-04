import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { concatHex, keccak256, type Hex } from "viem";

/**
 * One paid request. The prompt and the answer are kept only as hashes: the receipt proves that a payment bought a
 * piece of work without the box storing what the buyer asked.
 */
export interface Receipt {
  v: 1;
  ts: number;
  payer: string;
  txId: string;
  network: string;
  amountTinybar: string;
  model: string;
  promptSha256: string;
  outputSha256: string;
  promptTokens: number;
  completionTokens: number;
}

/** Sorted keys, no whitespace: the same receipt always encodes to the same bytes. */
export function canonicalReceipt(r: Receipt): string {
  return JSON.stringify(Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

export const receiptId = (r: Receipt): Hex => keccak256(new TextEncoder().encode(canonicalReceipt(r)));

// ---- merkle batch root: sorted-pair keccak, an odd node is carried up unchanged (OpenZeppelin-compatible) -----------

const pair = (a: Hex, b: Hex): Hex => (BigInt(a) <= BigInt(b) ? keccak256(concatHex([a, b])) : keccak256(concatHex([b, a])));

function nextLevel(level: Hex[]): Hex[] {
  const out: Hex[] = [];
  for (let i = 0; i < level.length; i += 2) out.push(i + 1 < level.length ? pair(level[i]!, level[i + 1]!) : level[i]!);
  return out;
}

export function merkleRoot(leaves: Hex[]): Hex {
  if (leaves.length === 0) throw new Error("cannot take the root of an empty batch");
  let level = leaves;
  while (level.length > 1) level = nextLevel(level);
  return level[0]!;
}

export function merkleProof(leaves: Hex[], index: number): Hex[] {
  if (index < 0 || index >= leaves.length) throw new Error("leaf index out of range");
  const proof: Hex[] = [];
  let level = leaves;
  let i = index;
  while (level.length > 1) {
    const sibling = i ^ 1;
    if (sibling < level.length) proof.push(level[sibling]!);
    level = nextLevel(level);
    i = Math.floor(i / 2);
  }
  return proof;
}

export function verifyProof(leaf: Hex, proof: Hex[], root: Hex): boolean {
  return proof.reduce((acc, p) => pair(acc, p), leaf) === root;
}

// ---- the ledger: append-only receipts, batches that consume them -------------------------------------------------

export interface PendingReceipt {
  id: Hex;
  receipt: Receipt;
}

export interface Batch {
  ids: Hex[];
  total: bigint;
  root: Hex;
}

export interface CommittedBatch extends Batch {
  nonce: number;
  settleTx: string;
}

function readLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const out: T[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      // a torn last line from a crash mid-write: everything before it is intact
    }
  }
  return out;
}

function appendLine(path: string, value: unknown): void {
  // If a crash left a partial line without its newline, start a fresh line so the new entry is not glued onto it.
  const needsBreak = existsSync(path) && !readFileSync(path, "utf8").endsWith("\n") && readFileSync(path, "utf8").length > 0;
  appendFileSync(path, (needsBreak ? "\n" : "") + JSON.stringify(value) + "\n");
}

export class Ledger {
  private receipts: PendingReceipt[];
  private batched = new Set<Hex>();
  private txIds = new Set<string>();

  constructor(
    private readonly receiptsPath: string,
    private readonly batchesPath: string,
  ) {
    this.receipts = readLines<PendingReceipt>(receiptsPath);
    for (const r of this.receipts) this.txIds.add(r.receipt.txId);
    for (const b of readLines<{ ids: Hex[] }>(batchesPath)) for (const id of b.ids) this.batched.add(id);
  }

  /** Records one paid request. A payment transaction pays for exactly one request, so a repeat is refused. */
  append(receipt: Receipt): Hex {
    if (this.txIds.has(receipt.txId)) throw new Error(`a receipt for payment ${receipt.txId} already exists`);
    const id = receiptId(receipt);
    appendLine(this.receiptsPath, { id, receipt });
    this.receipts.push({ id, receipt });
    this.txIds.add(receipt.txId);
    return id;
  }

  all(): PendingReceipt[] {
    return [...this.receipts];
  }

  pending(): PendingReceipt[] {
    return this.receipts.filter((r) => !this.batched.has(r.id));
  }

  /** The next batch: every pending receipt, in the order they were paid, with their summed amount and merkle root. */
  nextBatch(): Batch | null {
    const pending = this.pending();
    if (pending.length === 0) return null;
    const ids = pending.map((p) => p.id);
    return { ids, total: pending.reduce((n, p) => n + BigInt(p.receipt.amountTinybar), 0n), root: merkleRoot(ids) };
  }

  /** Every batch committed so far, oldest first (for publishing the ledger to HCS). */
  batches(): CommittedBatch[] {
    return readLines<{ nonce: number; root: Hex; total: string; ids: Hex[]; settleTx: string }>(this.batchesPath).map((b) => ({
      nonce: b.nonce, root: b.root, total: BigInt(b.total), ids: b.ids, settleTx: b.settleTx,
    }));
  }

  commitBatch(b: CommittedBatch): void {
    appendLine(this.batchesPath, { nonce: b.nonce, root: b.root, total: b.total.toString(), ids: b.ids, settleTx: b.settleTx });
    for (const id of b.ids) this.batched.add(id);
  }
}
