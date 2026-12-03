// Box side, step 2: answer a challenge. Reads the credential from the Challenged event, has the TPM activate it
// (only the chip that holds the EK private key, with the receipt key loaded, can), then reveals the secret on chain.
// Run: npm run box:respond -- <challenge-id> <receipt-public-area.hex>

import { readFileSync } from "node:fs";
import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { publicClient, report } from "../src/chain.js";
import { trustAddress } from "../src/constants.js";
import { activateOnTpm } from "../src/host.js";
import { readEvents } from "../src/logs.js";
import { trustAbi } from "../src/trust.js";

async function main() {
  const [idArg, areaFile] = process.argv.slice(2);
  if (!idArg || !areaFile) throw new Error("usage: 04-respond <challenge-id> <receipt-public-area.hex>");
  const id = BigInt(idArg);
  const address = trustAddress();
  const [event] = await readEvents(address, "Challenged", id);
  if (!event || event.eventName !== "Challenged") throw new Error(`no Challenged event for id ${id}`);
  const credential = Buffer.from(event.args.credential.slice(2), "hex");
  console.log(`credential ${credential.length} bytes, from challenge ${id} by ${event.args.challenger}`);

  const result = activateOnTpm(credential);
  if ("refused" in result) {
    console.log(`TPM REFUSED: ${result.refused}\nNo secret was released, so there is nothing to reveal.`);
    process.exitCode = 2;
    return;
  }
  console.log(`TPM released a ${result.secret.length}-byte secret`);

  const outcome = await report("reveal(secret, receipt public area)", () =>
    getWalletClient().writeContract({
      address, abi: trustAbi, functionName: "reveal", account: getIssuerAccount(), chain: undefined, gas: 1_200_000n,
      args: [id, `0x${result.secret.toString("hex")}`, `0x${readFileSync(areaFile, "utf8").trim()}`],
    }),
  );
  if (outcome.status !== "success") throw new Error("reveal reverted");
  const bound = await publicClient.readContract({ address, abi: trustAbi, functionName: "receiptModulus", args: [event.args.ekHash] });
  console.log(`\nread back: receiptModulus(${event.args.ekHash}) is ${(bound.length - 2) / 2} bytes`);
}

main().catch((e) => { console.error(e); process.exit(1); });
