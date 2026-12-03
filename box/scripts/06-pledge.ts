// Box side, step 3: pledge this chip to a bond. The pledge message is signed by the receipt key inside the TPM, so
// nobody else can use up the chip's single slot. Pledging a chip that is already pledged reverts.
// Run: npm run box:pledge -- <bond-address> [ek-certificate.hex]

import { readFileSync } from "node:fs";
import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { publicClient, report } from "../src/chain.js";
import { trustAddress } from "../src/constants.js";
import { ekHashOf, ekModulusFromCert } from "../src/ek.js";
import { signOnTpm } from "../src/host.js";
import { trustAbi } from "../src/trust.js";

async function main() {
  const [bond, certFile = new URL("../test/data/ek.hex", import.meta.url).pathname] = process.argv.slice(2);
  if (!bond) throw new Error("usage: 06-pledge <bond-address> [ek-certificate.hex]");
  const address = trustAddress();
  const ekHash = ekHashOf(ekModulusFromCert(Buffer.from(readFileSync(certFile, "utf8").trim(), "hex")));
  const message = await publicClient.readContract({ address, abi: trustAbi, functionName: "pledgeMessage", args: [ekHash, bond as `0x${string}`] });
  const signature = signOnTpm(Buffer.from(message.slice(2), "hex"));
  console.log(`TPM signed the pledge message (${signature.length} bytes)`);

  const outcome = await report(`pledge(chip ${ekHash.slice(0, 10)}…, bond ${bond})`, () =>
    getWalletClient().writeContract({
      address, abi: trustAbi, functionName: "pledge", account: getIssuerAccount(), chain: undefined, gas: 800_000n,
      args: [ekHash, bond as `0x${string}`, `0x${signature.toString("hex")}`],
    }),
  );
  const pledged = await publicClient.readContract({ address, abi: trustAbi, functionName: "pledgedTo", args: [ekHash] });
  console.log(`\nread back: pledgedTo(${ekHash.slice(0, 10)}…) = ${pledged}`);
  if (outcome.status !== "success") process.exitCode = 3;
}

main().catch((e) => { console.error(e); process.exit(1); });
