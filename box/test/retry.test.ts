import { test } from "node:test";
import assert from "node:assert/strict";
import { retry } from "../service/retry.js";

test("returns the first success without sleeping", async () => {
  const sleeps: number[] = [];
  assert.equal(await retry(async () => 7, { attempts: 3, delayMs: 10, sleep: async (ms) => void sleeps.push(ms) }), 7);
  assert.deepEqual(sleeps, []);
});

test("keeps trying after failures and sleeps between tries only", async () => {
  let calls = 0;
  const sleeps: number[] = [];
  const fails: number[] = [];
  const v = await retry(async () => { if (++calls < 3) throw new Error("dns"); return "up"; }, { attempts: 5, delayMs: 250, sleep: async (ms) => void sleeps.push(ms), onFail: (_e, n) => fails.push(n) });
  assert.equal(v, "up");
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [250, 250]);
  assert.deepEqual(fails, [1, 2]);
});

test("throws the last error after the last attempt and does not sleep after it", async () => {
  let calls = 0;
  const sleeps: number[] = [];
  await assert.rejects(retry(async () => { throw new Error(`fail ${++calls}`); }, { attempts: 3, delayMs: 1, sleep: async (ms) => void sleeps.push(ms) }), /fail 3/);
  assert.equal(calls, 3);
  assert.equal(sleeps.length, 2);
});
