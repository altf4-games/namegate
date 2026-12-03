// Node's built-in test runner. Run with: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { ekModulusFromCert, ekHashOf } from "../src/ek.js";

const data = new URL("./data/", import.meta.url);
const cert = Buffer.from(readFileSync(new URL("ek.hex", data), "utf8").trim(), "hex");
const ids = JSON.parse(readFileSync(new URL("ids.json", data), "utf8"));

test("the EK modulus is the 2048-bit RSA key inside the real certificate", () => {
  const modulus = ekModulusFromCert(cert);
  assert.equal(modulus.length, 256);
  assert.equal(modulus[0]! & 0x80, 0x80);
});

test("the EK hash matches the one the contract computes (sha256 of the modulus)", () => {
  const modulus = ekModulusFromCert(cert);
  assert.equal(ekHashOf(modulus), "0x" + createHash("sha256").update(modulus).digest("hex"));
  assert.equal(ekHashOf(modulus), ids.ekHash);
});

test("a certificate without an RSA key is refused", () => {
  assert.throws(() => ekModulusFromCert(Buffer.from("3003020100", "hex")));
});
