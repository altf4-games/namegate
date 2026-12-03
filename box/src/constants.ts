// Nuvoton TPM Root CA 2110 public key (P-256), read from the root certificate that the EK certificate's
// Authority Information Access field points at:
//   http://www.nuvoton.com/security/NTC-TPM-EK-Cert/Nuvoton TPM Root CA 2110.cer
// Root certificate SHA-256: 4aebe77a51ed29959a7f9f5e07a24a558dee8167f3985d724995a541c258dfda
//
// OPEN: that certificate came over plain HTTP and its fingerprint is not yet cross-checked against a second
// source, so this trust anchor is as strong as that one download. The contract treats it as an admin-set
// trust anchor, not a hard-coded one.
export const NUVOTON_ROOT_CA_2110 = {
  x: "0xfbfdb8ad81366f3f9e623236c736fda287574591a6dce07b78ca008814328b10",
  y: "0x228925e0b1378a8a57583dc7aeec637fdbe42cc0c9ad378ade15a1db2492e324",
  certSha256: "4aebe77a51ed29959a7f9f5e07a24a558dee8167f3985d724995a541c258dfda",
} as const;

export const MIRROR_NODE_ORIGIN = "https://testnet.mirrornode.hedera.com";
export const MIRROR_NODE_TESTNET = `${MIRROR_NODE_ORIGIN}/api/v1`;

/** TpmTrust on Hedera testnet (deployed 2026-12-03; override with TPM_TRUST_ADDRESS). */
export const TPM_TRUST_TESTNET = "0x71e3482f5c5e9dab95168cbbcf7fbfeb69e14fcf" as const;

export const trustAddress = (): `0x${string}` => (process.env.TPM_TRUST_ADDRESS ?? TPM_TRUST_TESTNET) as `0x${string}`;
