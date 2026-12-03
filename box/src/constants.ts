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

export const MIRROR_NODE_TESTNET = "https://testnet.mirrornode.hedera.com/api/v1";
