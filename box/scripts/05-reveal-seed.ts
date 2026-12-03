// Lender side, after the box revealed the secret: publish the seed material so anyone can rebuild the credential.
// Run: BOX_CHALLENGER_KEY=… npm run box:reveal-seed -- <state.json>

import { readFileSync } from "node:fs";
import { report, walletFromEnv } from "../src/chain.js";
import { trustAddress } from "../src/constants.js";
import { trustAbi } from "../src/trust.js";

async function main() {
  const stateFile = process.argv[2];
  if (!stateFile) throw new Error("usage: 05-reveal-seed <state.json>");
  const state = JSON.parse(readFileSync(stateFile, "utf8")) as { id: string; materialHex: string };
  const { account, client } = walletFromEnv("BOX_CHALLENGER_KEY");
  const outcome = await report("revealSeed(seed material)", () =>
    client.writeContract({ address: trustAddress(), abi: trustAbi, functionName: "revealSeed", account, chain: undefined, gas: 300_000n, args: [BigInt(state.id), `0x${state.materialHex}`] }),
  );
  if (outcome.status !== "success") throw new Error("revealSeed reverted");
}

main().catch((e) => { console.error(e); process.exit(1); });
