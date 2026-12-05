// A lender agent challenges the chip. The agent is independent of the box (its own account, its own money at stake in
// the auction), reads the EK from what the registry verified and the receipt key's public area from the registry's
// earlier Bound event, builds the credential, and posts it. After the chip answers, the same agent publishes its seed
// so anyone can rebuild the credential. State it must keep goes to a file outside the repository.
//
// Env: LENDER_A_PRIVATE_KEY or LENDER_B_PRIVATE_KEY (the key is never printed), TPM_TRUST_ADDRESS (the registry being
//      filled), RECEIPT_AREA_FROM (a registry whose Bound event names the receipt key; default the first live one),
//      BOX_OPERATOR_ADDRESS (refused as challenger), BOX_TREASURY_EVM (refused as challenger).
// Run: node --env-file=.env --import tsx box/scripts/46-lender-challenge.ts post a <state.json>
//      node --env-file=.env --import tsx box/scripts/46-lender-challenge.ts seed a <state.json>

import { readFileSync, writeFileSync } from "node:fs";
import { getIssuerAccount } from "../../hedera/src/client.js";
import { publicClient, report, walletFromEnv } from "../src/chain.js";
import { BOX_INSTANCE_TESTNET, trustAddress } from "../src/constants.js";
import { encodeMaterial } from "../src/credential.js";
import { postChallenge } from "../src/challenger.js";
import { ekHashOf, ekModulusFromCert } from "../src/ek.js";
import { assertIndependent, receiptAreaFromBound, type BoundEvent } from "../src/lenderChallenge.js";
import { readEvents } from "../src/logs.js";
import { trustAbi } from "../src/trust.js";

async function main() {
  const [phase, which, stateFile] = process.argv.slice(2);
  if (!["post", "seed"].includes(phase ?? "") || !["a", "b"].includes(which ?? "") || !stateFile) throw new Error("usage: 46-lender-challenge <post|seed> <a|b> <state.json>");
  const { account, client } = walletFromEnv(which === "a" ? "LENDER_A_PRIVATE_KEY" : "LENDER_B_PRIVATE_KEY");
  const address = trustAddress();
  console.log(`lender ${which} (${account.address}) acts as challenger on registry ${address}`);

  if (phase === "post") {
    const parties: Record<string, string> = { issuer: getIssuerAccount().address };
    if (process.env.BOX_OPERATOR_ADDRESS) parties.operator = process.env.BOX_OPERATOR_ADDRESS;
    if (process.env.BOX_TREASURY_EVM) parties["box treasury"] = process.env.BOX_TREASURY_EVM;
    assertIndependent(account.address, parties);

    const cert = Buffer.from(readFileSync(new URL("../test/data/ek.hex", import.meta.url), "utf8").trim(), "hex");
    const ekHash = ekHashOf(ekModulusFromCert(cert));
    const verified = await publicClient.readContract({ address, abi: trustAbi, functionName: "ekVerifiedAt", args: [ekHash] });
    if (verified === 0n) throw new Error("this registry has not verified the chip's certificate yet (npm run box:verify-ek)");

    const source = (process.env.RECEIPT_AREA_FROM ?? BOX_INSTANCE_TESTNET.trust) as `0x${string}`;
    const area = receiptAreaFromBound((await readEvents(source, "Bound", ekHash)) as unknown as BoundEvent[], ekHash);
    console.log(`receipt key public area (${area.length} bytes) read from the Bound event of ${source}, not from the box`);

    const posted = await postChallenge({ address, client, account, ekHash, receiptPublicArea: area });
    writeFileSync(stateFile, JSON.stringify({
      id: posted.id.toString(), ekHash: posted.ekHash, nameHex: posted.name.toString("hex"), secretHex: posted.secret.toString("hex"),
      materialHex: encodeMaterial(posted.material).toString("hex"), txHash: posted.txHash, challenger: account.address,
    }), { mode: 0o600 });
    console.log(`\nchallenge ${posted.id} posted; state in ${stateFile}. The box answers with: npm run box:respond -- ${posted.id} <receipt-public-area.hex>`);
    return;
  }

  const state = JSON.parse(readFileSync(stateFile, "utf8")) as { id: string; materialHex: string; challenger: string };
  if (state.challenger.toLowerCase() !== account.address.toLowerCase()) throw new Error("this state file belongs to another challenger");
  const bound = await readEvents(address, "Bound", BigInt(state.id), 0);
  if (bound.length === 0) throw new Error(`challenge ${state.id} has not been answered: no Bound event yet, so the seed would still be secret-protecting the credential`);
  const out = await report("revealSeed(seed material)", () =>
    client.writeContract({ address, abi: trustAbi, functionName: "revealSeed", account, chain: undefined, gas: 300_000n, args: [BigInt(state.id), `0x${state.materialHex}`] }),
  );
  if (out.status !== "success") throw new Error("revealSeed reverted");
}

main().catch((e) => { console.error(e); process.exit(1); });
