// Deploys TpmTrust to Hedera testnet from Foundry's compiled output (run `forge build` first) and registers the
// Nuvoton TPM Root CA 2110 key as the trust anchor. The admin is the operator account (flagged: whoever holds
// the admin key decides which roots count as genuine chips).
//
// Env: PREDECESSOR_TRUST (optional): the registry this one follows. A chip pledged there can be pledged here only once
//      the bond it backs there has paid every coupon with no arrears. Without it the registry stands alone.
// Run: npm run box:deploy-trust

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { encodeDeployData, type Abi } from "viem";
import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { report, publicClient } from "../src/chain.js";
import { NUVOTON_ROOT_CA_2110 } from "../src/constants.js";
import { trustAbi } from "../src/trust.js";

const artifactPath = fileURLToPath(new URL("../out/TpmTrust.sol/TpmTrust.json", import.meta.url));

async function main() {
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8")) as { abi: Abi; bytecode: { object: `0x${string}` } };
  const account = getIssuerAccount();
  const wallet = getWalletClient();

  const predecessor = (process.env.PREDECESSOR_TRUST ?? "0x0000000000000000000000000000000000000000") as `0x${string}`;
  console.log(`Deploying TpmTrust as ${account.address} (admin), predecessor ${predecessor}`);
  const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args: [account.address, predecessor] });
  const deploy = await report("deploy TpmTrust", () => wallet.sendTransaction({ account, chain: undefined, data, gas: 4_000_000n }));
  if (deploy.status !== "success") throw new Error("deployment reverted");
  const receipt = await publicClient.getTransactionReceipt({ hash: deploy.hash });
  const address = receipt.contractAddress;
  if (!address) throw new Error("no contract address in the receipt");
  console.log(`TpmTrust: ${address}\n`);

  const root = await report("trustRoot(Nuvoton TPM Root CA 2110)", () =>
    wallet.writeContract({ address, abi: trustAbi, functionName: "trustRoot", args: [NUVOTON_ROOT_CA_2110.x, NUVOTON_ROOT_CA_2110.y], account, chain: undefined, gas: 200_000n }),
  );
  if (root.status !== "success") throw new Error("trustRoot reverted");

  // Read back from chain state, not from the transaction.
  const { keccak256, encodeAbiParameters } = await import("viem");
  const key = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [NUVOTON_ROOT_CA_2110.x, NUVOTON_ROOT_CA_2110.y]));
  const trusted = await publicClient.readContract({ address, abi: trustAbi, functionName: "trustedRoot", args: [key] });
  const admin = await publicClient.readContract({ address, abi: trustAbi, functionName: "admin" });
  const readPredecessor = await publicClient.readContract({ address, abi: trustAbi, functionName: "predecessor" });
  console.log(`\nread back: trustedRoot = ${trusted}, admin = ${admin}, predecessor = ${readPredecessor}`);
  if (readPredecessor.toLowerCase() !== predecessor.toLowerCase()) throw new Error("the predecessor on chain is not the one asked for");
  if (!trusted) throw new Error("the trust anchor is not set");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
