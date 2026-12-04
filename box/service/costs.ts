import { appendFileSync, existsSync, readFileSync } from "node:fs";

/** One input the box paid for: who was paid, how much of what asset, the payment transaction, and hashes of what was asked and answered. */
export interface Cost {
  v: 1;
  ts: number;
  /** The seller's host, for a reader; `payTo` is the account that actually received the money. */
  counterparty: string;
  payTo: string;
  network: string;
  asset: string;
  /** Smallest units of `asset` (USDC has 6 decimals, so 2000 is $0.002). */
  amount: string;
  paymentTx: string;
  model: string;
  promptSha256: string;
  outputSha256: string;
  purpose: string;
}

/**
 * Append-only record of what the box spent on inputs. Read from disk on every call, because the service that publishes it
 * and the command that buys an input are separate processes. A payment transaction is recorded once.
 */
export class CostLedger {
  constructor(private readonly path: string) {}

  all(): Cost[] {
    if (!existsSync(this.path)) return [];
    const out: Cost[] = [];
    for (const line of readFileSync(this.path, "utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        out.push(JSON.parse(line) as Cost);
      } catch {
        // a torn last line from a crash mid-write
      }
    }
    return out;
  }

  append(c: Cost): void {
    if (this.all().some((x) => x.paymentTx === c.paymentTx)) throw new Error(`a cost for payment ${c.paymentTx} is already recorded`);
    const existing = existsSync(this.path) ? readFileSync(this.path, "utf8") : "";
    appendFileSync(this.path, (existing.length > 0 && !existing.endsWith("\n") ? "\n" : "") + JSON.stringify(c) + "\n");
  }

  /** Total spent in one asset, in its smallest units. */
  spent(network: string, asset: string): bigint {
    return this.all().filter((c) => c.network === network && c.asset === asset).reduce((n, c) => n + BigInt(c.amount), 0n);
  }
}
