// Sends cash to the servicer and settles one TPM-signed batch for it. STAND-IN: the cash is HBAR I send from my own
// account, so nothing here is revenue earned from a counterparty; the signature, the nonce and the waterfall are real.
// Run: npm run box:servicer-revenue -- <tinybar>

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { publicClient, report } from "../src/chain.js";
import { trustAddress } from "../src/constants.js";
import { ekHashOf, ekModulusFromCert } from "../src/ek.js";
import { signOnTpm } from "../src/host.js";
import { servicerAbi, servicerAddress } from "../src/servicer.js";
import { trustAbi } from "../src/trust.js";

export async function books(address: `0x${string}`) {
  const r = (functionName: "reserve" | "operatorOwed" | "gasFund" | "arrears" | "sweep" | "unaccounted" | "pendingFees" | "totalCredited" | "couponsDone" | "running") => publicClient.readContract({ address, abi: servicerAbi, functionName });
  const [reserve, operatorOwed, gasFund, arrears, sweep, unaccounted, pendingFees, totalCredited, couponsDone, running] = await Promise.all([
    r("reserve"), r("operatorOwed"), r("gasFund"), r("arrears"), r("sweep"), r("unaccounted"), r("pendingFees"), r("totalCredited"), r("couponsDone"), r("running"),
  ]);
  return { reserve, operatorOwed, gasFund, arrears, sweep, unaccounted, pendingFees, totalCredited, couponsDone, running };
}

async function main() {
  const tinybar = BigInt(process.argv[2] ?? "");
  const servicer = servicerAddress();
  const trust = trustAddress();
  const account = getIssuerAccount();
  const wallet = getWalletClient();
  const cert = Buffer.from(readFileSync(new URL("../test/data/ek.hex", import.meta.url), "utf8").trim(), "hex");
  const ekHash = ekHashOf(ekModulusFromCert(cert));

  const cash = await report(`cash: send ${tinybar} tinybar to the servicer`, () =>
    wallet.sendTransaction({ account, chain: undefined, to: servicer, value: tinybar * 10_000_000_000n, gas: 200_000n }),
  );
  if (cash.status !== "success") throw new Error("cash transfer reverted");

  const nonce = await publicClient.readContract({ address: trust, abi: trustAbi, functionName: "nextNonce", args: [ekHash] });
  const root = `0x${createHash("sha256").update(`servicer check batch ${nonce}: cash sent from my own account, no revenue behind it`).digest("hex")}` as const;
  const message = await publicClient.readContract({ address: trust, abi: trustAbi, functionName: "batchMessage", args: [ekHash, nonce, root, tinybar] });
  const signature = signOnTpm(Buffer.from(message.slice(2), "hex"));
  console.log(`TPM signed batch ${nonce} (${signature.length} bytes)`);

  const settled = await report(`servicer.settleBatch(nonce ${nonce}, total ${tinybar})`, () =>
    wallet.writeContract({ address: servicer, abi: servicerAbi, functionName: "settleBatch", args: [root, tinybar, `0x${signature.toString("hex")}`], account, chain: undefined, gas: 900_000n }),
  );
  console.log("\nread back:", await books(servicer));
  if (settled.status !== "success") process.exitCode = 3;
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
