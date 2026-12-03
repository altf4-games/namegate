// Node's built-in test runner. Run with: npm run test:unit
//
// TPM2_MakeCredential in TypeScript. The OAEP half is checked against OpenSSL (an independent
// implementation); the symmetric half is checked by the round trip and by the known-answer test
// in credential.chip.test.ts, whose vector was accepted by the real chip's ActivateCredential.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, privateDecrypt, constants, type KeyObject } from "node:crypto";
import {
  makeCredential, openCredential, parseCredentialFile, auditCredential, nameOf, kdfa,
  encodeMaterial, decodeMaterial, randomMaterial,
} from "../src/credential.js";

function softwareEk() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicExponent: 65537 });
  const jwk = publicKey.export({ format: "jwk" });
  return { privateKey, modulus: Buffer.from(jwk.n!, "base64url") };
}
const secret = Buffer.alloc(32, 7);
const name = nameOf(Buffer.from("a stand-in public area"));

/** Independent inverse built on OpenSSL's OAEP: recovers the seed, then opens the credential. */
function recover(privateKey: KeyObject, file: Buffer, nm: Buffer) {
  const { credentialBlob, encryptedSeed } = parseCredentialFile(file);
  const seed = privateDecrypt(
    { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256", oaepLabel: Buffer.from("IDENTITY\0") },
    encryptedSeed,
  );
  return { seed, secret: openCredential({ seed, name: nm, credentialBlob }) };
}

test("the TPM name is nameAlg sha256 followed by the digest of the public area", () => {
  const area = Buffer.from("public area bytes");
  assert.equal(nameOf(area).toString("hex"), "000b" + createHash("sha256").update(area).digest("hex"));
});

test("kdfa output length follows the requested bits and differs by label", () => {
  const key = Buffer.alloc(32, 1);
  assert.equal(kdfa(key, "STORAGE", name, Buffer.alloc(0), 128).length, 16);
  assert.equal(kdfa(key, "INTEGRITY", Buffer.alloc(0), Buffer.alloc(0), 256).length, 32);
  assert.equal(kdfa(key, "X", Buffer.alloc(0), Buffer.alloc(0), 520).length, 65);
  assert.notDeepEqual(kdfa(key, "A", name, Buffer.alloc(0), 256), kdfa(key, "B", name, Buffer.alloc(0), 256));
});

test("OpenSSL recovers the seed and the secret from a credential made for the EK", () => {
  const { privateKey, modulus } = softwareEk();
  const { file } = makeCredential({ ekModulus: modulus, name, secret });
  const got = recover(privateKey, file, name);
  assert.equal(got.seed.length, 32);
  assert.deepEqual(got.secret, secret);
});

test("a different EK cannot open the credential", () => {
  const a = softwareEk();
  const b = softwareEk();
  const { file } = makeCredential({ ekModulus: a.modulus, name, secret });
  assert.throws(() => recover(b.privateKey, file, name));
});

test("a credential made for one key name is refused for another (integrity check)", () => {
  const { privateKey, modulus } = softwareEk();
  const { file } = makeCredential({ ekModulus: modulus, name, secret });
  const other = nameOf(Buffer.from("another key"));
  assert.equal(recover(privateKey, file, other).secret, null);
});

test("every single-byte change to the credential blob is detected", () => {
  const { privateKey, modulus } = softwareEk();
  const { file } = makeCredential({ ekModulus: modulus, name, secret });
  const { credentialBlob } = parseCredentialFile(file);
  const { seed } = recover(privateKey, file, name);
  for (let i = 0; i < credentialBlob.length; i++) {
    const bad = Buffer.from(credentialBlob);
    bad[i] ^= 1;
    assert.equal(openCredential({ seed, name, credentialBlob: bad }), null, `byte ${i}`);
  }
});

test("the same seed material gives byte-identical output", () => {
  const { modulus } = softwareEk();
  const material = randomMaterial();
  const a = makeCredential({ ekModulus: modulus, name, secret, material }).file;
  const b = makeCredential({ ekModulus: modulus, name, secret, material }).file;
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, makeCredential({ ekModulus: modulus, name, secret }).file);
});

test("the file uses the tpm2-tools layout: magic, version, TPM2B_ID_OBJECT, TPM2B_ENCRYPTED_SECRET", () => {
  const { modulus } = softwareEk();
  const { file } = makeCredential({ ekModulus: modulus, name, secret });
  assert.equal(file.subarray(0, 8).toString("hex"), "badcc0de00000001");
  assert.equal(file.readUInt16BE(8), 68);
  assert.equal(file.readUInt16BE(8 + 2 + 68), 256);
  assert.equal(file.length, 336);
});

test("seed material survives encoding", () => {
  const m = randomMaterial();
  const raw = encodeMaterial(m);
  assert.equal(raw.length, 64);
  assert.deepEqual(decodeMaterial(raw), m);
  assert.throws(() => decodeMaterial(raw.subarray(1)));
});

test("an auditor recomputes the whole credential from the revealed material", () => {
  const { modulus } = softwareEk();
  const { file, material } = makeCredential({ ekModulus: modulus, name, secret });
  assert.equal(auditCredential({ file, ekModulus: modulus, name, secret, material }), true);
});

test("the audit fails if the credential targeted another EK, name, secret or used other material", () => {
  const a = softwareEk();
  const b = softwareEk();
  const { file, material } = makeCredential({ ekModulus: a.modulus, name, secret });
  const base = { file, ekModulus: a.modulus, name, secret, material };
  assert.equal(auditCredential({ ...base, ekModulus: b.modulus }), false);
  assert.equal(auditCredential({ ...base, name: nameOf(Buffer.from("x")) }), false);
  assert.equal(auditCredential({ ...base, secret: Buffer.alloc(32, 8) }), false);
  assert.equal(auditCredential({ ...base, material: randomMaterial() }), false);
  const flipped = Buffer.from(file);
  flipped[flipped.length - 1] ^= 1;
  assert.equal(auditCredential({ ...base, file: flipped }), false);
});

test("secrets of unusable length are refused", () => {
  const { modulus } = softwareEk();
  assert.throws(() => makeCredential({ ekModulus: modulus, name, secret: Buffer.alloc(0) }));
  assert.throws(() => makeCredential({ ekModulus: modulus, name, secret: Buffer.alloc(33) }));
});

test("only a 2048-bit EK modulus is accepted", () => {
  assert.throws(() => makeCredential({ ekModulus: Buffer.alloc(255, 0x80), name, secret }));
});

// Known answer: this exact file was fed to TPM2_ActivateCredential on the Dell OptiPlex's Nuvoton chip
// (box/tools/tpm-activate.sh), which released the secret below. A wrong key name was refused by the same
// chip with "integrity check failed". Rebuilding it from the stored material must be byte-identical.
test("the credential the real chip accepted is reproduced byte for byte", async () => {
  const { readFileSync } = await import("node:fs");
  const d = new URL("./data/", import.meta.url);
  const hex = (f: string) => Buffer.from(readFileSync(new URL(f, d), "utf8").trim(), "hex");
  const cert = hex("ek.hex");
  const at = cert.indexOf(Buffer.from("0282010100", "hex"));
  const ekModulus = cert.subarray(at + 5, at + 5 + 256);
  const name = nameOf(hex("pub.hex"));
  const secret = hex("chip-credential.secret.hex");
  const material = decodeMaterial(hex("chip-credential.material.hex"));
  const file = hex("chip-credential.hex");
  assert.equal(secret.toString("latin1"), "typescript makecredential check!");
  assert.deepEqual(makeCredential({ ekModulus, name, secret, material }).file, file);
  assert.equal(auditCredential({ file, ekModulus, name, secret, material }), true);
});
