import { test } from "node:test";
import assert from "node:assert/strict";
import { SettlementMonitor, shortError, lowBalance } from "../service/settlementMonitor.js";

const failed = (error: string) => ({ status: "failed" as const, stage: "submit" as const, error });
const settled = { status: "settled" as const, nonce: 5n, txHash: "0xabc", receipts: 3, total: 30n };

test("a fresh monitor has nothing to report", () => {
  assert.deepEqual(new SettlementMonitor().snapshot(), { failedAttempts: 0, lastError: null, lastSettledAtS: null, submitterBalanceTinybar: null });
});

test("each failed batch counts and keeps the latest reason", () => {
  const m = new SettlementMonitor();
  m.record(failed("first"), 100);
  m.record(failed("second"), 160);
  assert.deepEqual(m.snapshot(), { failedAttempts: 2, lastError: "second", lastSettledAtS: null, submitterBalanceTinybar: null });
});

test("a settled batch clears the failures and stamps the time", () => {
  const m = new SettlementMonitor();
  m.record(failed("boom"), 100);
  m.record(settled, 200);
  assert.deepEqual(m.snapshot(), { failedAttempts: 0, lastError: null, lastSettledAtS: 200, submitterBalanceTinybar: null });
});

test("an idle round changes nothing", () => {
  const m = new SettlementMonitor();
  m.record(failed("boom"), 100);
  m.record({ status: "idle" }, 160);
  assert.equal(m.snapshot().failedAttempts, 1);
  assert.equal(m.snapshot().lastError, "boom");
});

test("a settled batch keeps the earlier settle time through later failures", () => {
  const m = new SettlementMonitor();
  m.record(settled, 200);
  m.record(failed("later"), 300);
  assert.equal(m.snapshot().lastSettledAtS, 200);
  assert.equal(m.snapshot().failedAttempts, 1);
});

test("the balance is kept as tinybar text, converted from the wei the RPC reports", () => {
  const m = new SettlementMonitor();
  m.setBalanceWei(629_758_040_000_000_000n);
  assert.equal(m.snapshot().submitterBalanceTinybar, "62975804");
});

test("the reason is its first line, trimmed and capped", () => {
  assert.equal(shortError("  line one \nline two"), "line one");
  assert.equal(shortError("x".repeat(500)).length, 160);
  assert.equal(shortError(""), "unknown error");
});

test("a balance below the threshold is low, at the threshold it is not", () => {
  assert.equal(lowBalance(299n, 300n), true);
  assert.equal(lowBalance(300n, 300n), false);
  assert.equal(lowBalance(301n, 300n), false);
});
