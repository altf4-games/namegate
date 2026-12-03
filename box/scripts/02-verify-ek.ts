// Box side, step 1: submit the EK certificate. The contract checks Nuvoton's signature over it on chain.
// Run: npm run box:verify-ek [-- <ek-certificate.hex>]

import { readFileSync } from "node:fs";
import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { publicClient, report } from "../src/chain.js";
import { NUVOTON_ROOT_CA_2110 } from "../src/constants.js";
import { trustAddress } from "../src/constants.js";
import { ekHashOf, ekModulusFromCert } from "../src/ek.js";
import { trustAbi } from "../src/trust.js";

async function main() {
  const certFile = process.argv[2] ?? new URL("../test/data/ek.hex", import.meta.url).pathname;
  const cert = Buffer.from(readFileSync(certFile, "utf8").trim(), "hex");
  const ekHash = ekHashOf(ekModulusFromCert(cert));
  const address = trustAddress();
  console.log(`EK certificate ${cert.length} bytes, expected ekHash ${ekHash}`);

  const outcome = await report("verifyEk(certificate, Nuvoton Root CA 2110)", () =>
    getWalletClient().writeContract({
      address, abi: trustAbi, functionName: "verifyEk", account: getIssuerAccount(), chain: undefined, gas: 2_000_000n,
      args: [`0x${cert.toString("hex")}`, NUVOTON_ROOT_CA_2110.x, NUVOTON_ROOT_CA_2110.y],
    }),
  );
  if (outcome.status !== "success") throw new Error("verifyEk reverted");
  const at = await publicClient.readContract({ address, abi: trustAbi, functionName: "ekVerifiedAt", args: [ekHash] });
  console.log(`\nread back: ekVerifiedAt(${ekHash}) = ${at}`);
  if (at === 0n) throw new Error("the chip is not recorded as verified");
}

main().catch((e) => { console.error(e); process.exit(1); });
