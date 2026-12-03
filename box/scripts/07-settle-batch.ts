// Box side: settle one receipt batch. The TPM signs (contract, chain, chip, nonce, root, total); only the bond the
// chip is pledged to may submit it. Here the bond is the operator account, a stand-in until the bond contract
// calls this itself, and the batch root and total are a stand-in too: no revenue stands behind them.
// Run: npm run box:settle-batch [-- <ek-certificate.hex>]

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { publicClient, report } from "../src/chain.js";
import { trustAddress } from "../src/constants.js";
import { ekHashOf, ekModulusFromCert } from "../src/ek.js";
import { signOnTpm } from "../src/host.js";
import { trustAbi } from "../src/trust.js";

async function main() {
  const certFile = process.argv[2] ?? new URL("../test/data/ek.hex", import.meta.url).pathname;
  const address = trustAddress();
  const ekHash = ekHashOf(ekModulusFromCert(Buffer.from(readFileSync(certFile, "utf8").trim(), "hex")));
  const nonce = await publicClient.readContract({ address, abi: trustAbi, functionName: "nextNonce", args: [ekHash] });
  const root = `0x${createHash("sha256").update(`settleBatch check batch ${nonce}: no revenue behind this root`).digest("hex")}` as const;
  const total = 0n;
  const message = await publicClient.readContract({ address, abi: trustAbi, functionName: "batchMessage", args: [ekHash, nonce, root, total] });
  const signature = signOnTpm(Buffer.from(message.slice(2), "hex"));
  console.log(`TPM signed batch ${nonce} (${signature.length} bytes)`);

  const outcome = await report(`settleBatch(nonce ${nonce})`, () =>
    getWalletClient().writeContract({
      address, abi: trustAbi, functionName: "settleBatch", account: getIssuerAccount(), chain: undefined, gas: 600_000n,
      args: [ekHash, root, total, `0x${signature.toString("hex")}`],
    }),
  );
  const next = await publicClient.readContract({ address, abi: trustAbi, functionName: "nextNonce", args: [ekHash] });
  console.log(`\nread back: nextNonce = ${next}`);
  if (outcome.status !== "success") process.exitCode = 3;
}

main().catch((e) => { console.error(e); process.exit(1); });
