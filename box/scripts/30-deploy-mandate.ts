// Deploys the mandate pair: MandateBeacon on Sepolia (reads agent caps from ENS text records) and MandateMirror on
// Hedera testnet (receives them over CCIP). Each takes the other's address as an immutable argument, so the mirror's
// address is predicted from the Hedera operator's next nonce, the beacon is deployed to it, then the mirror is
// deployed immediately and checked to land exactly there (as NameGate v1 did for its compliance pair).
//
// Env (from .env): SEPOLIA_RPC_URL, ISSUER_PRIVATE_KEY, HEDERA_OPERATOR_KEY, ISSUER_USER_REGISTRY_ADDRESS,
//   ISSUER_RESOLVER_ADDRESS, ATTESTATION_SIGNERS, ATTESTATION_THRESHOLD, ATTESTATION_VALIDITY_WINDOW_SECONDS.
// Run: npm run box:deploy-mandate

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { encodeDeployData, getContractAddress, type Abi } from "viem";
import { namehash } from "viem/ens";
import { getIssuerAccount as hederaIssuer, getWalletClient as hederaWallet } from "../../hedera/src/client.js";
import { publicClient as sepoliaPublic, getWalletClient as sepoliaWallet, getIssuerAccount as sepoliaIssuer } from "../../ens/src/client.js";
import { PARENT_NAME } from "../../ens/src/constants.js";
import { CCIP_SEPOLIA_ROUTER, CCIP_HEDERA_TESTNET_SELECTOR, CCIP_HEDERA_TESTNET_ROUTER } from "../../ens/src/ccip.js";
import { publicClient as hederaPublic, report } from "../src/chain.js";
import { confirmTransaction } from "../../shared/src/tx.js";
import { sepolia } from "viem/chains";

/** Sepolia's CCIP chain selector, as Hedera's router knows it (same value NameGate v1's mirror uses). */
const SEPOLIA_SOURCE_SELECTOR = 16015286601757825753n;

type Artifact = { abi: Abi; bytecode: { object: `0x${string}` } };
const load = (name: string): Artifact =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../out/${name}.sol/${name}.json`, import.meta.url)), "utf-8"));
const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n} in .env`);
  return v;
};

async function main() {
  const beaconArt = load("MandateBeacon");
  const mirrorArt = load("MandateMirror");
  const operator = hederaIssuer();
  const nonce = await hederaPublic.getTransactionCount({ address: operator.address });
  const predictedMirror = getContractAddress({ from: operator.address, nonce: BigInt(nonce) });
  const gasLimit = BigInt(process.env.DESTINATION_GAS_LIMIT ?? "400000");
  console.log(`Predicted MandateMirror (Hedera operator ${operator.address}, nonce ${nonce}): ${predictedMirror}\n`);

  // 1. Beacon on Sepolia.
  const registry = need("ISSUER_USER_REGISTRY_ADDRESS") as `0x${string}`;
  const resolver = need("ISSUER_RESOLVER_ADDRESS") as `0x${string}`;
  const parentNode = namehash(PARENT_NAME);
  const sWallet = sepoliaWallet();
  const beaconHash = await sWallet.deployContract({
    abi: beaconArt.abi,
    bytecode: beaconArt.bytecode.object,
    account: sepoliaIssuer(),
    chain: sepolia,
    args: [registry, parentNode, resolver, CCIP_SEPOLIA_ROUTER, CCIP_HEDERA_TESTNET_SELECTOR, predictedMirror, gasLimit],
  });
  const beaconReceipt = await confirmTransaction(sepoliaPublic, beaconHash, "MandateBeacon deployment");
  const beacon = beaconReceipt.contractAddress;
  if (!beacon) throw new Error("no beacon address");
  console.log(`MandateBeacon (Sepolia): ${beacon}  tx ${beaconHash}  gas ${beaconReceipt.gasUsed}\n`);

  // 2. Mirror on Hedera, immediately, from the same operator nonce.
  const signers = need("ATTESTATION_SIGNERS").split(",").map((s) => s.trim()) as `0x${string}`[];
  const threshold = BigInt(process.env.ATTESTATION_THRESHOLD ?? "2");
  const window = BigInt(process.env.ATTESTATION_VALIDITY_WINDOW_SECONDS ?? "600");
  const data = encodeDeployData({
    abi: mirrorArt.abi,
    bytecode: mirrorArt.bytecode.object,
    args: [CCIP_HEDERA_TESTNET_ROUTER, SEPOLIA_SOURCE_SELECTOR, beacon, signers, threshold, window],
  });
  const hWallet = hederaWallet();
  const deploy = await report("deploy MandateMirror", () =>
    hWallet.sendTransaction({ account: operator, chain: undefined, data, gas: 5_000_000n }),
  );
  if (deploy.status !== "success") throw new Error("mirror deployment reverted");
  const mirror = (await hederaPublic.getTransactionReceipt({ hash: deploy.hash })).contractAddress;
  if (!mirror) throw new Error("no mirror address");
  console.log(`MandateMirror (Hedera): ${mirror}`);
  if (mirror.toLowerCase() !== predictedMirror.toLowerCase()) {
    throw new Error(`mirror landed at ${mirror}, not ${predictedMirror}: the beacon's receiver is wrong, redeploy both`);
  }

  // Read both back instead of trusting the receipts.
  const receiver = await sepoliaPublic.readContract({ address: beacon, abi: beaconArt.abi, functionName: "receiver" });
  const sender = await hederaPublic.readContract({ address: mirror, abi: mirrorArt.abi, functionName: "sourceSender" });
  console.log(`\nbeacon.receiver  = ${receiver}\nmirror.sourceSender = ${sender}`);
  if ((receiver as string).toLowerCase() !== mirror.toLowerCase()) throw new Error("beacon.receiver is not the mirror");
  if ((sender as string).toLowerCase() !== beacon.toLowerCase()) throw new Error("mirror.sourceSender is not the beacon");
  console.log(`\nMANDATE_BEACON_ADDRESS=${beacon}\nMANDATE_MIRROR_ADDRESS=${mirror}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
