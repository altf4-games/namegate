import { test } from "node:test";
import assert from "node:assert/strict";
import { isGasPriceTooLow, withGasPriceRetry } from "../src/gasRetry.js";

const tooLow = new Error("RPC Request failed. Details: [Request ID: x] Gas price '1694516874459' is below configured minimum gas price '1770000000000'");

test("recognises the relay's minimum-gas-price refusal", () => {
  assert.equal(isGasPriceTooLow(tooLow), true);
  assert.equal(isGasPriceTooLow({ details: "Gas price '1' is below configured minimum gas price '2'" }), true);
});

test("does not treat other errors as a gas price problem", () => {
  assert.equal(isGasPriceTooLow(new Error("execution reverted")), false);
  assert.equal(isGasPriceTooLow(new Error("insufficient funds for gas * price + value")), false);
  assert.equal(isGasPriceTooLow(undefined), false);
});

test("retries once the price has moved and returns the second result", async () => {
  let calls = 0;
  const out = await withGasPriceRetry(async () => {
    if (++calls === 1) throw tooLow;
    return "0xhash";
  }, { delayMs: 1 });
  assert.equal(out, "0xhash");
  assert.equal(calls, 2);
});

test("gives up after the attempts are used and rethrows the original error", async () => {
  let calls = 0;
  await assert.rejects(
    withGasPriceRetry(async () => { calls++; throw tooLow; }, { attempts: 3, delayMs: 1 }),
    (e: Error) => e === tooLow,
  );
  assert.equal(calls, 3);
});

test("does not retry an unrelated failure", async () => {
  let calls = 0;
  const other = new Error("execution reverted");
  await assert.rejects(withGasPriceRetry(async () => { calls++; throw other; }, { delayMs: 1 }), (e: Error) => e === other);
  assert.equal(calls, 1);
});
