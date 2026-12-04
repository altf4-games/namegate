import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { Cost } from "./costs.js";
import type { Ledger } from "./receipts.js";
import type { SettlementSnapshot } from "./settlementMonitor.js";

/** HCS accepts up to 1,024 bytes per message; a longer one would be split into chunks a reader has to reassemble. */
export const HCS_MESSAGE_LIMIT = 1024;

/** Where messages go. The real one is a Hedera Consensus Service topic; tests use a recording stand-in. */
export interface HcsSink {
  submit(message: string): Promise<{ sequence: string }>;
}

export interface LedgerEvent {
  /** Stable identity of the entry: readers drop a repeat with the same key (see HcsPublisher on the crash window). */
  key: string;
  message: string;
}

/**
 * The box's revenue ledger as public messages: one per paid request (hashes only, never the prompt or the answer) and
 * one per settled batch with its root, total and the chain transaction, and one per input the box paid for. Anyone can recompute a batch's root from the
 * receipt ids and compare it with the root the servicer contract accepted.
 */
export function ledgerEvents(ledger: Ledger, servicer?: string, costs: Cost[] = []): LedgerEvent[] {
  const out: LedgerEvent[] = [];
  for (const { id, receipt: r } of ledger.all()) {
    const key = `rev:${id}`;
    out.push({
      key,
      message: JSON.stringify({
        v: 1, type: "revenue", key, receiptId: id, at: r.ts, payer: r.payer, amountTinybar: r.amountTinybar,
        paymentTx: r.txId, model: r.model, promptSha256: r.promptSha256, outputSha256: r.outputSha256,
      }),
    });
  }
  for (const b of ledger.batches()) {
    const key = `batch:${b.nonce}`;
    out.push({
      key,
      message: JSON.stringify({
        v: 1, type: "batch", key, nonce: b.nonce, root: b.root, totalTinybar: b.total.toString(), receipts: b.ids.length,
        settleTx: b.settleTx, ...(servicer ? { servicer } : {}),
      }),
    });
  }
  for (const c of costs) {
    const key = `cost:${c.paymentTx}`;
    out.push({
      key,
      message: JSON.stringify({
        v: 1, type: "cost", key, at: c.ts, counterparty: c.counterparty, payTo: c.payTo, network: c.network, asset: c.asset,
        amount: c.amount, paymentTx: c.paymentTx, model: c.model, promptSha256: c.promptSha256, outputSha256: c.outputSha256, purpose: c.purpose,
      }),
    });
  }
  return out;
}

/**
 * Publishes ledger events to HCS in order, once each. What has been posted is kept in a file, so a restart does not post
 * again. It stops at the first failure so the topic never shows a later entry before an earlier one, and the next call
 * retries from there. One window remains: a crash after the sink accepted a message and before the file records it
 * posts that entry a second time on restart; HCS has no idempotency key, so readers dedupe on `key`.
 */
export class HcsPublisher {
  private posted = new Set<string>();

  constructor(
    private readonly sink: HcsSink,
    private readonly postedPath: string,
    private readonly log: (line: string) => void = () => {},
  ) {
    if (existsSync(postedPath)) {
      for (const line of readFileSync(postedPath, "utf8").split("\n")) {
        if (line.trim() === "") continue;
        try {
          this.posted.add((JSON.parse(line) as { key: string }).key);
        } catch {
          // a torn last line from a crash mid-write
        }
      }
    }
  }

  postedCount(): number {
    return this.posted.size;
  }

  async publishPending(events: LedgerEvent[]): Promise<number> {
    let n = 0;
    for (const e of events) {
      if (this.posted.has(e.key)) continue;
      if (Buffer.byteLength(e.message) > HCS_MESSAGE_LIMIT) throw new Error(`message ${e.key} is over the ${HCS_MESSAGE_LIMIT}-byte HCS limit`);
      try {
        const { sequence } = await this.sink.submit(e.message);
        const needsBreak = existsSync(this.postedPath) && !readFileSync(this.postedPath, "utf8").endsWith("\n") && readFileSync(this.postedPath, "utf8").length > 0;
        appendFileSync(this.postedPath, (needsBreak ? "\n" : "") + JSON.stringify({ key: e.key, sequence }) + "\n");
        this.posted.add(e.key);
        n++;
        this.log(`hcs ${e.key} -> sequence ${sequence}`);
      } catch (err) {
        this.log(`hcs publish stopped at ${e.key}: ${(err as Error).message}`);
        return n;
      }
    }
    return n;
  }

  /** Not tracked: a liveness signal. A dashboard shows "offline since" from the consensus time of the last one. */
  async heartbeat(info: { pendingReceipts: number; lastBatchNonce: number | null; settlement?: SettlementSnapshot }): Promise<void> {
    const message = JSON.stringify({ v: 1, type: "heartbeat", at: Math.floor(Date.now() / 1000), ...info });
    await this.sink.submit(message);
  }
}
