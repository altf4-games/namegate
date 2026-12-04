import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { encodeFunctionData, parseAbi } from "viem";
// @ts-expect-error plain JS module shared with the page
import { decodeVerifyEk, parseCert, sha256Hex, readCertificate, succeeded } from "../dashboard/certModel.js";

// The chip's real EK certificate (public: it is on chain in the verifyEk call).
const ekHex = readFileSync(new URL("./data/ek.hex", import.meta.url), "utf8").trim().replace(/^0x/, "");
const ek = Uint8Array.from(ekHex.match(/../g)!, (b) => parseInt(b, 16));
const X = "0xfbfdb8ad81366f3f9e623236c736fda287574591a6dce07b78ca008814328b10";
const Y = "0x228925e0b1378a8a57583dc7aeec637fdbe42cc0c9ad378ade15a1db2492e324";
const calldata = encodeFunctionData({ abi: parseAbi(["function verifyEk(bytes cert, bytes32 rootX, bytes32 rootY)"]), functionName: "verifyEk", args: [`0x${ekHex}`, X, Y] });

test("the certificate and the root key come back out of the verifyEk calldata byte for byte", () => {
  const d = decodeVerifyEk(calldata);
  assert.deepEqual(Array.from(d.cert), Array.from(ek));
  assert.equal(d.rootX, X);
  assert.equal(d.rootY, Y);
  assert.throws(() => decodeVerifyEk("0xdeadbeef00"), /not a verifyEk call/);
});

test("the real EK certificate parses to Nuvoton's root as issuer, an empty subject, its dates and an RSA-2048 key", () => {
  const c = parseCert(ek);
  assert.deepEqual(c.issuer, { CN: "Nuvoton TPM Root CA 2110", O: "Nuvoton Technology Corporation", C: "TW" });
  assert.deepEqual(c.subject, {});
  assert.deepEqual([c.notBefore, c.notAfter], ["2017-03-14", "2037-03-10"]);
  assert.deepEqual([c.keyAlg, c.keyBits, c.signatureAlg, c.bytes], ["RSA", 2048, "ECDSA with SHA-256", 990]);
});

test("the fingerprint is the SHA-256 recorded when the certificate was read from the chip", async () => {
  assert.equal(await sha256Hex(ek), "59132bc346901e7e02faee870b3854b2cac4e37b7cddb5a8f1b9a9822701f6aa");
});

test("readCertificate skips other calls and failed ones, and takes the first successful verifyEk", async () => {
  const results = [
    { function_parameters: "0x60a03460", error_message: null, hash: "0xdeploy", timestamp: "1.0" },
    { function_parameters: calldata, error_message: "0x08c379a0", hash: "0xfailed", timestamp: "2.0" },
    { function_parameters: calldata, error_message: null, hash: "0xgood", timestamp: "1796327123.7", gas_used: 648327 },
  ];
  const c = await readCertificate(async () => ({ ok: true, json: async () => ({ results, links: { next: null } }) }), "https://m", "0xT");
  assert.equal(c.tx, "0xgood");
  assert.equal(c.atS, 1796327123);
  assert.equal(c.sha256.slice(0, 8), "59132bc3");
  assert.equal(succeeded({ error_message: "0x" }), true);
  assert.equal(succeeded({ error_message: "0x1234" }), false);
});
