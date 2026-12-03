import { createHash } from "node:crypto";

// DER: AlgorithmIdentifier rsaEncryption (NULL parameters), then BIT STRING → SEQUENCE → INTEGER (zero-padded 2048-bit modulus).
const RSA_ENCRYPTION = Buffer.from("300d06092a864886f70d0101010500", "hex");
const MODULUS_INTEGER_HEADER = Buffer.from("0282010100", "hex");

/** The RSA-2048 public modulus of an endorsement-key certificate. The contract parses the same field on chain. */
export function ekModulusFromCert(cert: Buffer): Buffer {
  const alg = cert.indexOf(RSA_ENCRYPTION);
  if (alg < 0) throw new Error("certificate has no rsaEncryption key");
  const at = cert.indexOf(MODULUS_INTEGER_HEADER, alg);
  if (at < 0 || at + 5 + 256 > cert.length) throw new Error("certificate has no 2048-bit RSA modulus");
  return Buffer.from(cert.subarray(at + 5, at + 5 + 256));
}

/** Key of the pledge registry: sha256 of the EK modulus. One entry per physical chip. */
export function ekHashOf(modulus: Buffer): `0x${string}` {
  return `0x${createHash("sha256").update(modulus).digest("hex")}`;
}
