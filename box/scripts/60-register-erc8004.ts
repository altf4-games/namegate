// Registers an agent in the ERC-8004 IdentityRegistry on Hedera testnet and points its agentURI at a registration file
// carried fully on chain (a base64 data: URI). Two transactions: register() mints the agent id, then setAgentURI() stores
// the card, which has to name that id. Idempotent: an owner that already has an agent is read back, not registered twice.
// Run: KEY_ENV=BOX_TREASURY_KEY npm run box:register-agent -- box|lendera|lenderb
// The key is read from the named environment variable and never printed.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decodeEventLog, parseAbi } from "viem";
import { agentCard, dataUri, parseDataUri, type Service } from "../agent/agentCard.js";
import { publicClient, report, walletFromEnv } from "../src/chain.js";
import { ERC8004_IDENTITY_REGISTRY_TESTNET as REGISTRY } from "../src/constants.js";

const abi = parseAbi([
  "function register() returns (uint256 agentId)",
  "function setAgentURI(uint256 agentId, string newURI)",
  "function tokenURI(uint256 agentId) view returns (string)",
  "function ownerOf(uint256 agentId) view returns (address)",
  "function balanceOf(address owner) view returns (uint256)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);

const DASHBOARD = "https://box-bond.vercel.app/";
const BOX_URL = "https://dane-profound-arguably.ngrok-free.app";
const topicOf = (file: string) => readFileSync(fileURLToPath(new URL(`../agent-state/${file}`, import.meta.url)), "utf8").trim();

const KINDS: Record<string, { name: string; description: string; services: () => Service[]; x402Support: boolean }> = {
  box: {
    name: "Box Bond treasury",
    description: "A Dell OptiPlex with a Nuvoton TPM 2.0 that sells compute over x402 on Hedera. Its revenue receipts are signed by the chip and settled into the servicer contract of a bond; it also buys inference over x402 from Rhizo. The chip proves which machine signed, not that the buyers are honest.",
    services: () => [
      { name: "web", endpoint: DASHBOARD },
      { name: "x402-compute", endpoint: `${BOX_URL}/v1/complete` },
      { name: "HCS", endpoint: "hedera:testnet:topic:0.0.11724077", version: "revenue and cost ledger" },
    ],
    x402Support: true,
  },
  lendera: {
    name: "Box Bond lender agent A (lendera)",
    description: "A software lender that decides from raw ledger facts, through a model, whether to bid in the bond's continuous clearing auction. Its human writes its mandate (highest price, largest exposure) on its ENS name, and the auction's validation hook enforces it on every bid.",
    services: () => [
      { name: "ENS", endpoint: "lendera.namegate.eth", version: "v1" },
      { name: "web", endpoint: DASHBOARD },
      { name: "HCS", endpoint: `hedera:testnet:topic:${topicOf("lendera-topic.txt")}`, version: "decision log" },
    ],
    x402Support: false,
  },
  lenderb: {
    name: "Box Bond lender agent B (lenderb)",
    description: "A second software lender with a different mandate, reading the same ledgers. It decides, through a model, whether to bid in the bond's continuous clearing auction; its mandate is written by its human on its ENS name and enforced by the auction's validation hook.",
    services: () => [
      { name: "ENS", endpoint: "lenderb.namegate.eth", version: "v1" },
      { name: "web", endpoint: DASHBOARD },
      { name: "HCS", endpoint: `hedera:testnet:topic:${topicOf("lenderb-topic.txt")}`, version: "decision log" },
    ],
    x402Support: false,
  },
};

async function main() {
  const kind = process.argv[2] ?? "";
  const k = KINDS[kind];
  if (!k) throw new Error(`usage: box:register-agent -- ${Object.keys(KINDS).join("|")}`);
  const keyEnv = process.env.KEY_ENV ?? (kind === "box" ? "BOX_TREASURY_KEY" : kind === "lendera" ? "LENDER_A_PRIVATE_KEY" : "LENDER_B_PRIVATE_KEY");
  const { account, client } = walletFromEnv(keyEnv);
  const owned = (await publicClient.readContract({ address: REGISTRY, abi, functionName: "balanceOf", args: [account.address] })) as bigint;
  console.log(`${kind}: owner ${account.address} holds ${owned} agent(s) in ${REGISTRY}`);
  if (owned > 0n) throw new Error("this owner already has an agent registered; read it back instead of registering again (see the tokenURI of its id)");

  const reg = await report("register()", () => client.writeContract({ address: REGISTRY, abi, functionName: "register", account, chain: undefined, gas: 600_000n }), abi);
  if (reg.status !== "success") throw new Error("register reverted");
  const receipt = await publicClient.getTransactionReceipt({ hash: reg.hash });
  let agentId: bigint | undefined;
  for (const l of receipt.logs) {
    try {
      const ev = decodeEventLog({ abi, data: l.data, topics: l.topics });
      if (ev.eventName === "Registered") agentId = ev.args.agentId;
    } catch {
      // another event of the same transaction
    }
  }
  if (agentId === undefined) throw new Error("no Registered event in the receipt");
  console.log(`agent id ${agentId}`);

  const card = agentCard({ name: k.name, description: k.description, agentId, registry: REGISTRY, services: k.services(), x402Support: k.x402Support });
  const uri = dataUri(card);
  console.log(`card ${Buffer.byteLength(uri)} bytes as a data URI`);
  const set = await report("setAgentURI(agentId, card)", () => client.writeContract({ address: REGISTRY, abi, functionName: "setAgentURI", args: [agentId!, uri], account, chain: undefined, gas: 900_000n }), abi);
  if (set.status !== "success") throw new Error("setAgentURI reverted");

  const back = (await publicClient.readContract({ address: REGISTRY, abi, functionName: "tokenURI", args: [agentId] })) as string;
  const owner = (await publicClient.readContract({ address: REGISTRY, abi, functionName: "ownerOf", args: [agentId] })) as string;
  const ok = back === uri && owner.toLowerCase() === account.address.toLowerCase();
  console.log(`read back: ownerOf ${owner}, tokenURI ${back === uri ? "equals" : "DIFFERS from"} the card; card name "${parseDataUri(back).name}", registrations ${JSON.stringify(parseDataUri(back).registrations)}`);
  if (!ok) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
