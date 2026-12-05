// Nuvoton TPM Root CA 2110 public key (P-256), read from the root certificate that the EK certificate's
// Authority Information Access field points at:
//   http://www.nuvoton.com/security/NTC-TPM-EK-Cert/Nuvoton TPM Root CA 2110.cer
// Root certificate SHA-256: 4aebe77a51ed29959a7f9f5e07a24a558dee8167f3985d724995a541c258dfda
//
// Cross-checked against a second channel on 2026-12-03: Nuvoton's "TPM EK Certificate Chain Rev2.1" PDF
// (https://tmall.nuvoton.com/export/sites/nuvoton/files/security/Nuvoton_TPM_EK_Certificate_Chain_Rev2.1.pdf, over
// HTTPS, SHA-256 838ad4b400039ff7c98c3ad41c2f495a72bc512edfb3a7db3875d2731a0b2528) lists this root with SHA-1
// thumbprint 4c 62 38 50 16 d6 19 cd 03 cb 68 b1 67 57 2f 6a d6 8e 37 de and subject key identifier
// 9f bb 79 aa 0f 52 62 78 be d1 50 92 9a 71 71 e9 6a 35 be f7; the certificate used here has both. The PDF is the
// same vendor's own publication, and the thumbprint is SHA-1, so this is a consistency check, not an independent
// third party. The contract still treats the key as an admin-set trust anchor.
export const NUVOTON_ROOT_CA_2110 = {
  x: "0xfbfdb8ad81366f3f9e623236c736fda287574591a6dce07b78ca008814328b10",
  y: "0x228925e0b1378a8a57583dc7aeec637fdbe42cc0c9ad378ade15a1db2492e324",
  certSha256: "4aebe77a51ed29959a7f9f5e07a24a558dee8167f3985d724995a541c258dfda",
} as const;

export const MIRROR_NODE_ORIGIN = "https://testnet.mirrornode.hedera.com";
export const MIRROR_NODE_TESTNET = `${MIRROR_NODE_ORIGIN}/api/v1`;

/** TpmTrust on Hedera testnet the servicer is wired to (deployed 2026-12-04; override with TPM_TRUST_ADDRESS). The chip is pledged to the servicer below. */
export const TPM_TRUST_TESTNET = "0xd3b3039ac184a219eac574694765c578944a44b1" as const;

/**
 * Records of the instances from the first verified coupon-chain run (2026-12-04). That servicer was deployed before
 * tick sequence numbers and stall recovery: its `payCoupon()` takes no argument, so the current ABI in servicer.ts
 * does not match it. Scripts therefore require BOND_SERVICER_ADDRESS; deploy a current instance with box:deploy-servicer.
 */
export const BOND_SERVICER_TESTNET = "0x693071b7387d0374d51426f2d7999577cefa60bc" as const;
export const FEE_VAULT_TESTNET = "0x692ef1551957672377b2fc5d3b5220703e4c0992" as const;

export const trustAddress = (): `0x${string}` => (process.env.TPM_TRUST_ADDRESS ?? TPM_TRUST_TESTNET) as `0x${string}`;

/**
 * The instance the box service runs against (current ABI, deployed 2026-12-04): its TpmTrust, the servicer the chip
 * is pledged to (account 0.0.11718059, which is also where x402 payments are sent) and the fee vault that pays for its
 * scheduled calls. The box and the scripts read these from the environment; these records say which ones were live.
 */
export const BOX_INSTANCE_TESTNET = {
  trust: "0x52fac6f5cff99321e62156c7242dee60f1e90297",
  servicer: "0x1349632fef7db1070061e5d76c3d2bcff52ecef6",
  servicerAccount: "0.0.11718059",
  vault: "0xf582414b85430cc37d14ee4c07c81bc9afb4c597",
} as const;

/**
 * The mandate pair, hook and agent names from the bond-auction run (2026-12-04). Beacon on Sepolia, the rest on Hedera
 * testnet. The auction itself is a one-off contract (address in research-notes), not a standing deployment.
 */
export const MANDATE_INSTANCE_TESTNET = {
  beaconSepolia: "0x89bcc0c96ddbde895f5368022cf79bd5767eac89",
  mirror: "0x8c7040cf43dc54f99885014bed3dc6e792adea4a",
  hook: "0xbb1ffd58d4c4a464757e93084cf31ad0238e30f3",
  agents: { lendera: "0x824770AF596121642DB2CAaE4949e731C9f63245", lenderb: "0x60B2b92b2Bb0a74893581Ca3917547110d9EFB0f" },
} as const;

/** ERC-8004 IdentityRegistry on Hedera testnet (a proxy; `getVersion()` read 2.0.0 on 2026-12-04). The ERC is a draft. */
export const ERC8004_IDENTITY_REGISTRY_TESTNET = "0x8004A818BFB912233c491871b3d84c89A494BD9e" as const;

/**
 * The second bond, deployed 2026-12-05 once the first had matured: a new TpmTrust whose `predecessor` is the registry above (a chip
 * moves on only when its earlier bond has paid every coupon with no arrears), a new servicer and fee vault, and the same chip
 * pledged again, this time after a challenge posted by lendera. Coupons every 8 h, 14 in all.
 */
export const SECOND_BOND_TESTNET = {
  trust: "0x5794703aa6004f23cf86ff89004b0d73bc16896d",
  servicer: "0xc88400a0b4b93f885b5b679be10c7e0baed00dc4",
  servicerAccount: "0.0.11740932",
  vault: "0x40a3755abaf628aa6a024d830fa138074fc48082",
  ledgerTopic: "0.0.11740991",
} as const;
