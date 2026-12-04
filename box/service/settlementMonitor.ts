// What an operator (and the public dashboard) can see about the batch job without reading the service journal: how many
// batches in a row failed and why, when one last settled, and what the submitting account holds. Added after the account
// that submits `settleBatch` ran below the gas hold on 2026-12-04 and 110 paid receipts queued with nothing but a journal
// line to show it.
import type { BatchOutcome } from "./batch.js";

export interface SettlementSnapshot {
  failedAttempts: number;
  lastError: string | null;
  lastSettledAtS: number | null;
  submitterBalanceTinybar: string | null;
}

const WEI_PER_TINYBAR = 10_000_000_000n;

/** The first line of an error, trimmed and capped, so a public heartbeat never carries a stack or a long dump. */
export function shortError(message: string): string {
  const first = (message ?? "").split("\n")[0].trim();
  return first ? first.slice(0, 160) : "unknown error";
}

export const lowBalance = (balanceTinybar: bigint, thresholdTinybar: bigint): boolean => balanceTinybar < thresholdTinybar;

export class SettlementMonitor {
  private failedAttempts = 0;
  private lastError: string | null = null;
  private lastSettledAtS: number | null = null;
  private balanceTinybar: bigint | null = null;

  record(o: BatchOutcome, nowS: number): void {
    if (o.status === "settled") {
      this.failedAttempts = 0;
      this.lastError = null;
      this.lastSettledAtS = nowS;
    } else if (o.status === "failed") {
      this.failedAttempts += 1;
      this.lastError = shortError(o.error);
    }
  }

  setBalanceWei(wei: bigint): void {
    this.balanceTinybar = wei / WEI_PER_TINYBAR;
  }

  snapshot(): SettlementSnapshot {
    return { failedAttempts: this.failedAttempts, lastError: this.lastError, lastSettledAtS: this.lastSettledAtS, submitterBalanceTinybar: this.balanceTinybar === null ? null : this.balanceTinybar.toString() };
  }
}
