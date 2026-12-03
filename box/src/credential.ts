// TPM2_MakeCredential in TypeScript (TPM 2.0 Part 1, "Credential Protection"), so a lender agent can
// challenge a chip with nothing but Node and the EK's public key.
//
// A credential binds a secret to two things at once: the EK (the seed is RSA-OAEP encrypted to it) and
// the TPM name of one specific key (the name is mixed into the symmetric key and the HMAC). Only a TPM
// that holds the EK private key AND has that exact key loaded can release the secret.
//
// The OAEP padding is normally random, which would make the encryption impossible to recompute. Here the
// challenger derives it from explicit seed material, and publishing that material after the secret is
// public lets anyone rebuild the credential byte for byte (auditCredential).

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const MAGIC_AND_VERSION = Buffer.from("badcc0de00000001", "hex"); // tpm2-tools credential file header
const OAEP_LABEL = Buffer.from("IDENTITY\0", "latin1");
const RSA_BYTES = 256;
const E = 65537n;

export interface SeedMaterial {
  /** The MakeCredential seed; also what the TPM recovers with the EK. */
  seed: Buffer;
  /** The randomness inside RSA-OAEP. */
  oaepSeed: Buffer;
}

export function randomMaterial(): SeedMaterial {
  return { seed: randomBytes(32), oaepSeed: randomBytes(32) };
}

export function encodeMaterial(m: SeedMaterial): Buffer {
  return Buffer.concat([m.seed, m.oaepSeed]);
}

export function decodeMaterial(raw: Buffer): SeedMaterial {
  if (raw.length !== 64) throw new Error(`seed material is 64 bytes, got ${raw.length}`);
  return { seed: Buffer.from(raw.subarray(0, 32)), oaepSeed: Buffer.from(raw.subarray(32)) };
}

const sha256 = (...parts: Buffer[]) => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
};
const u16 = (n: number) => Buffer.from([n >> 8, n & 0xff]);
const u32 = (n: number) => Buffer.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);

/** TPM name of an object: nameAlg (sha256 = 0x000b) followed by the digest of its public area. */
export function nameOf(publicArea: Buffer): Buffer {
  return Buffer.concat([u16(0x000b), sha256(publicArea)]);
}

/** KDFa from TPM 2.0 Part 1 (SP 800-108 counter mode with HMAC-SHA-256). */
export function kdfa(key: Buffer, label: string, contextU: Buffer, contextV: Buffer, bits: number): Buffer {
  if (bits % 8 !== 0) throw new Error("kdfa: bits must be a multiple of 8");
  const want = bits / 8;
  const blocks: Buffer[] = [];
  for (let i = 1, got = 0; got < want; i++) {
    const block = createHmac("sha256", key)
      .update(u32(i))
      .update(Buffer.from(label, "latin1"))
      .update(Buffer.from([0]))
      .update(contextU)
      .update(contextV)
      .update(u32(bits))
      .digest();
    blocks.push(block);
    got += block.length;
  }
  return Buffer.concat(blocks).subarray(0, want);
}

function mgf1(seed: Buffer, length: number): Buffer {
  const out: Buffer[] = [];
  for (let c = 0, got = 0; got < length; c++) {
    const block = sha256(seed, u32(c));
    out.push(block);
    got += block.length;
  }
  return Buffer.concat(out).subarray(0, length);
}

const xor = (a: Buffer, b: Buffer) => Buffer.from(a.map((byte, i) => byte ^ b[i]!));

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = base % mod;
  for (let e = exp; e > 0n; e >>= 1n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
  }
  return result;
}

/** RSA-OAEP (SHA-256, label "IDENTITY\0") with caller-supplied randomness, then the raw RSA public operation. */
function oaepEncrypt(modulus: Buffer, message: Buffer, oaepSeed: Buffer): Buffer {
  const hLen = 32;
  const psLen = RSA_BYTES - 2 * hLen - 2 - message.length;
  if (psLen < 0) throw new Error("message too long for OAEP");
  const db = Buffer.concat([sha256(OAEP_LABEL), Buffer.alloc(psLen), Buffer.from([1]), message]);
  const maskedDb = xor(db, mgf1(oaepSeed, db.length));
  const maskedSeed = xor(oaepSeed, mgf1(maskedDb, hLen));
  const em = Buffer.concat([Buffer.from([0]), maskedSeed, maskedDb]);
  const n = BigInt("0x" + modulus.toString("hex"));
  const c = modPow(BigInt("0x" + em.toString("hex")), E, n);
  return Buffer.from(c.toString(16).padStart(RSA_BYTES * 2, "0"), "hex");
}

export interface MadeCredential {
  /** Same layout as `tpm2_makecredential -o`: feed it to `tpm2_activatecredential -i`. */
  file: Buffer;
  /** Publish this after the secret is revealed so the credential can be audited. */
  material: SeedMaterial;
}

export function makeCredential(p: { ekModulus: Buffer; name: Buffer; secret: Buffer; material?: SeedMaterial }): MadeCredential {
  if (p.ekModulus.length !== RSA_BYTES) throw new Error("the EK modulus must be 2048 bits (256 bytes)");
  if (p.secret.length < 1 || p.secret.length > 32) throw new Error("the secret must be 1 to 32 bytes");
  const material = p.material ?? randomMaterial();
  if (material.seed.length !== 32 || material.oaepSeed.length !== 32) throw new Error("seed material is 32 + 32 bytes");

  const symKey = kdfa(material.seed, "STORAGE", p.name, Buffer.alloc(0), 128);
  const cipher = createCipheriv("aes-128-cfb", symKey, Buffer.alloc(16));
  const encIdentity = Buffer.concat([cipher.update(Buffer.concat([u16(p.secret.length), p.secret])), cipher.final()]);
  const hmacKey = kdfa(material.seed, "INTEGRITY", Buffer.alloc(0), Buffer.alloc(0), 256);
  const outerHmac = createHmac("sha256", hmacKey).update(encIdentity).update(p.name).digest();

  const idObject = Buffer.concat([u16(outerHmac.length), outerHmac, encIdentity]);
  const encryptedSeed = oaepEncrypt(p.ekModulus, material.seed, material.oaepSeed);
  const file = Buffer.concat([MAGIC_AND_VERSION, u16(idObject.length), idObject, u16(encryptedSeed.length), encryptedSeed]);
  return { file, material };
}

export function parseCredentialFile(file: Buffer): { credentialBlob: Buffer; encryptedSeed: Buffer } {
  if (!file.subarray(0, 8).equals(MAGIC_AND_VERSION)) throw new Error("not a credential file");
  const idLen = file.readUInt16BE(8);
  const idEnd = 10 + idLen;
  const credentialBlob = file.subarray(10, idEnd);
  const seedLen = file.readUInt16BE(idEnd);
  if (seedLen !== RSA_BYTES || idEnd + 2 + seedLen !== file.length) throw new Error("malformed credential file");
  return { credentialBlob, encryptedSeed: file.subarray(idEnd + 2) };
}

/** Software inverse of the symmetric half (the TPM does this inside ActivateCredential). Null if the integrity check fails. */
export function openCredential(p: { seed: Buffer; name: Buffer; credentialBlob: Buffer }): Buffer | null {
  const blob = p.credentialBlob;
  if (blob.length < 2 + 32 + 2 || blob.readUInt16BE(0) !== 32) return null;
  const outerHmac = blob.subarray(2, 34);
  const encIdentity = blob.subarray(34);
  const hmacKey = kdfa(p.seed, "INTEGRITY", Buffer.alloc(0), Buffer.alloc(0), 256);
  const expected = createHmac("sha256", hmacKey).update(encIdentity).update(p.name).digest();
  if (!timingSafeEqual(expected, outerHmac)) return null;
  const symKey = kdfa(p.seed, "STORAGE", p.name, Buffer.alloc(0), 128);
  const decipher = createDecipheriv("aes-128-cfb", symKey, Buffer.alloc(16));
  const inner = Buffer.concat([decipher.update(encIdentity), decipher.final()]);
  if (inner.length < 2 || inner.readUInt16BE(0) !== inner.length - 2) return null;
  return inner.subarray(2);
}

/** Rebuilds the credential from the revealed material and compares it byte for byte with the one that was posted. */
export function auditCredential(p: { file: Buffer; ekModulus: Buffer; name: Buffer; secret: Buffer; material: SeedMaterial }): boolean {
  try {
    const again = makeCredential({ ekModulus: p.ekModulus, name: p.name, secret: p.secret, material: p.material });
    return again.file.length === p.file.length && timingSafeEqual(again.file, p.file);
  } catch {
    return false;
  }
}
