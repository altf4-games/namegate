import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash as nodeHash, randomBytes } from "node:crypto";
import { createHash } from "../agent/browser/cryptoShim.js";

test("the browser SHA-256 matches node's on empty, short, block-edge and random inputs, strings and bytes", () => {
  const inputs: Uint8Array[] = [new Uint8Array(0), new TextEncoder().encode("abc"), ...[55, 56, 63, 64, 65, 119, 120, 1000].map((n) => randomBytes(n))];
  for (let i = 0; i < 40; i++) inputs.push(randomBytes(Math.floor(Math.random() * 5000)));
  for (const b of inputs) assert.equal(createHash("sha256").update(b).digest("hex"), nodeHash("sha256").update(b).digest("hex"));
  assert.equal(createHash("sha256").update("héllo ✓").digest("hex"), nodeHash("sha256").update("héllo ✓").digest("hex"));
  assert.equal(createHash("sha256").update("ab").update("c").digest("hex"), nodeHash("sha256").update("abc").digest("hex"));
});
