// Keeps the compliance records of everyone in the bond auction from lapsing. The compliance mirror drops a record 24 h after it
// was last published; republishing is permissionless (anyone can call the beacon) and costs about 0.0004 Sepolia ETH each. This reads
// each record's age from Hedera, republishes the ones that are due, and remembers when it sent each so a message still in flight
// (about 19 minutes) is not sent twice.
//
// Env: MIRROR_ADDRESS (the compliance mirror), optional REFRESH_STATE (default ~/.box-bond-refresh.json).
//   On the box (no repo, no issuer key): REFRESH_PRIVATE_KEY, a throwaway Sepolia key holding a little ETH, plus SEPOLIA_RPC_URL
//   and BEACON_ADDRESS; the script publishes in-process. Anywhere else it runs `npm run ens:beacon-publish`, which reads the
//   issuer key. This script never prints a key.
// Run: node --env-file=.env --import tsx box/scripts/70-refresh-compliance.ts [--dry] [--force label]

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { toFunctionSelector } from "viem";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { publishCompliance } from "../src/beaconPublish.js";
import { MIRROR_NODE_TESTNET, MANDATE_INSTANCE_TESTNET } from "../src/constants.js";
import { dueLabels, type Entry } from "../src/refresh.js";

// Resolved only on the fallback path: a bundled build (the box) has no import.meta.url.
const repoRoot = () => fileURLToPath(new URL("../../", import.meta.url));
const STATE = process.env.REFRESH_STATE ?? join(homedir(), ".box-bond-refresh.json");
const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v;
};

/** Everyone whose eligibility the auction depends on: label, and the address the compliance mirror knows them by. */
const PEOPLE: { label: string; address: string }[] = [
  // The seller is the issuer's Hedera account; its address is public, so this script needs no issuer key.
  { label: "boxbondseller", address: "0x972699BF2A9453a94B5c1D74017869e3589a0bEF" },
  { label: "lendera", address: MANDATE_INSTANCE_TESTNET.agents.lendera },
  { label: "lenderb", address: MANDATE_INSTANCE_TESTNET.agents.lenderb },
  // The two auctions that are open past judging (more can be added: REFRESH_AUCTIONS="label=0xaddress,label=0xaddress").
  { label: "boxbondstanding", address: "0x901F4748815Dd5ea1EFa824B31a2Ba4E5C65a212" },
  { label: "boxbondsecondd", address: "0x9e3b7684b27a780F7e71421123A6C9656c052b97" },
  ...(process.env.REFRESH_AUCTIONS ?? "").split(",").filter(Boolean).map((p) => {
    const [label, address] = p.split("=");
    return { label, address };
  }),
];

async function read(fn: string, address: string): Promise<bigint> {
  const data = toFunctionSelector(fn) + address.replace(/^0x/, "").toLowerCase().padStart(64, "0");
  const r = await fetch(`${MIRROR_NODE_TESTNET}/contracts/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ block: "latest", to: need("MIRROR_ADDRESS"), data }) });
  if (!r.ok) throw new Error(`mirror contracts/call ${r.status}`);
  return BigInt(((await r.json()) as { result: string }).result);
}

function inProcessPublisher(privateKey: string) {
  const account = privateKeyToAccount((privateKey.startsWith("0x") ? privateKey : `0x${privateKey}`) as `0x${string}`);
  const transport = http(need("SEPOLIA_RPC_URL"));
  const publicClient = createPublicClient({ chain: sepolia, transport });
  const walletClient = createWalletClient({ chain: sepolia, transport, account });
  const beacon = need("BEACON_ADDRESS") as `0x${string}`;
  return (label: string) => publishCompliance({ publicClient, walletClient } as never, { beacon, account }, label);
}

async function main() {
  const dry = process.argv.includes("--dry");
  const sent: Record<string, number> = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
  const now = Math.floor(Date.now() / 1000);
  const entries: Entry[] = [];
  for (const p of PEOPLE) {
    const [authorized, stale] = await Promise.all([read("isAuthorized(address)", p.address), read("staleness(address)", p.address)]);
    // staleness reads as the largest uint256 for an account the mirror has never held.
    entries.push({ label: p.label, authorized: authorized === 1n, staleS: stale > 10n ** 12n ? null : Number(stale), lastSentS: sent[p.label] ?? null });
  }
  for (const e of entries) console.log(`${e.label}: ${e.authorized ? "authorised" : "NOT authorised"}, ${e.staleS === null ? "never recorded" : `${Math.round(e.staleS / 60)} min old`}${e.lastSentS ? `, last sent ${Math.round((now - e.lastSentS) / 60)} min ago` : ""}`);
  const due = dueLabels(entries, now);
  console.log(due.length ? `due: ${due.join(", ")}` : "nothing due");
  if (dry) return;
  const forced = process.argv.includes("--force") ? [process.argv[process.argv.indexOf("--force") + 1]] : [];
  if (forced[0] && !PEOPLE.some((p) => p.label === forced[0])) throw new Error(`--force: unknown label ${forced[0]}`);
  const key = process.env.REFRESH_PRIVATE_KEY;
  const publisher = key ? inProcessPublisher(key) : null;
  for (const label of [...new Set([...due, ...forced])]) {
    try {
      if (publisher) {
        const out = await publisher(label);
        console.log(`publish tx ${out.hash} gas ${out.gasUsed}, sent ${out.value} wei`);
      } else {
        execFileSync("npm", ["run", "ens:beacon-publish", "--", label], { cwd: repoRoot(), stdio: ["ignore", "pipe", "pipe"], env: process.env });
      }
      sent[label] = now;
      writeFileSync(STATE, JSON.stringify(sent, null, 1), { mode: 0o600 });
      console.log(`republished ${label}`);
    } catch (e) {
      const err = e as Error & { shortMessage?: string; details?: string };
      console.error(`republishing ${label} failed: ${err.shortMessage ?? err.message.split("\n")[0]}${err.details ? ` (${err.details.slice(0, 200)})` : ""}`);
      process.exitCode = 1;
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
