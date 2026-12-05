import { test } from "node:test";
import assert from "node:assert/strict";
import { publishCompliance, FEE_BUFFER_BPS, type PublishClients } from "../src/beaconPublish.js";

const BEACON = "0x8eac059e7d80f5635094f5c3313e4361d2594d63" as const;
const CALLER = "0x1111111111111111111111111111111111111111" as const;
const ACCOUNT = { address: CALLER, type: "local" };

function fakes(over: { fee?: bigint; balance?: bigint; status?: string; simulateThrows?: boolean } = {}) {
  const calls: string[] = [];
  const quotedFor: unknown[][] = [];
  let simulated: { value?: bigint; args?: unknown[]; account?: unknown } = {};
  const clients: PublishClients = {
    publicClient: {
      readContract: async (a) => { calls.push(`read:${a.functionName}`); quotedFor.push(a.args); assert.equal(a.address, BEACON); return over.fee ?? 1_000_000n; },
      getBalance: async () => { calls.push("balance"); return over.balance ?? 10n ** 18n; },
      simulateContract: async (a) => { calls.push("simulate"); simulated = a; if (over.simulateThrows) throw new Error("revert: not published"); return { request: { marker: "req" } }; },
      waitForTransactionReceipt: async () => { calls.push("wait"); return { status: over.status ?? "success", gasUsed: 425_979n }; },
    },
    walletClient: { writeContract: async (r) => { calls.push("write"); assert.deepEqual(r, { marker: "req" }); return "0xabc" as `0x${string}`; } },
  };
  return { clients, calls, quotedFor, simulated: () => simulated };
}

test("sends the quoted fee plus the buffer, for the label it was given, from the caller", async () => {
  const f = fakes({ fee: 1_000_000n });
  const out = await publishCompliance(f.clients, { beacon: BEACON, account: ACCOUNT }, "boxbondsecondd");
  assert.equal(out.value, 1_000_000n + (1_000_000n * FEE_BUFFER_BPS) / 10_000n);
  assert.equal(f.simulated().value, out.value);
  assert.deepEqual(f.quotedFor, [["boxbondsecondd"]]);
  assert.deepEqual(f.simulated().args, ["boxbondsecondd"]);
  assert.equal(f.simulated().account, ACCOUNT, "the local account object, so the wallet client signs locally");
  assert.equal(out.hash, "0xabc");
  assert.equal(out.gasUsed, 425_979n);
});

test("the buffer is 20 percent, which the beacon refunds", () => {
  assert.equal(FEE_BUFFER_BPS, 2000n);
});

test("simulates before it writes, and writes before it waits", async () => {
  const f = fakes();
  await publishCompliance(f.clients, { beacon: BEACON, account: ACCOUNT }, "lendera");
  assert.deepEqual(f.calls, ["read:quote", "balance", "simulate", "write", "wait"]);
});

test("refuses, without spending anything, when the caller cannot cover the fee", async () => {
  const f = fakes({ fee: 1_000_000n, balance: 1_199_999n });
  await assert.rejects(() => publishCompliance(f.clients, { beacon: BEACON, account: ACCOUNT }, "lendera"), /Fund 0x1111/);
  assert.ok(!f.calls.includes("simulate") && !f.calls.includes("write"));
});

test("a balance of exactly the amount to send is enough", async () => {
  const f = fakes({ fee: 1_000_000n, balance: 1_200_000n });
  await publishCompliance(f.clients, { beacon: BEACON, account: ACCOUNT }, "lendera");
  assert.ok(f.calls.includes("write"));
});

test("a simulation that reverts stops before any transaction is sent", async () => {
  const f = fakes({ simulateThrows: true });
  await assert.rejects(() => publishCompliance(f.clients, { beacon: BEACON, account: ACCOUNT }, "lendera"), /revert/);
  assert.ok(!f.calls.includes("write"));
});

test("a mined transaction that reverted is an error, not a success", async () => {
  const f = fakes({ status: "reverted" });
  await assert.rejects(() => publishCompliance(f.clients, { beacon: BEACON, account: ACCOUNT }, "lendera"), /reverted/);
});
