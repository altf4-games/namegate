// Keeps the compliance records of everyone in the bond auction from lapsing. The compliance mirror drops a record 24 h after it
// was last published; republishing is permissionless (anyone can call the beacon) and costs about 0.0004 Sepolia ETH each. This reads
// each record's age from Hedera, republishes the ones that are due, and remembers when it sent each so a message still in flight
// (about 19 minutes) is not sent twice.
//
// Env: SEPOLIA_RPC_URL and ISSUER_PRIVATE_KEY (read by `npm run ens:beacon-publish`; this script never reads or prints a key),
//      MIRROR_ADDRESS (the compliance mirror), optional REFRESH_STATE (default ~/.box-bond-refresh.json).
// Run: node --env-file=.env --import tsx box/scripts/70-refresh-compliance.ts [--dry]

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { toFunctionSelector } from "viem";
import { getIssuerAccount } from "../../hedera/src/client.js";
import { MIRROR_NODE_TESTNET, MANDATE_INSTANCE_TESTNET } from "../src/constants.js";
import { dueLabels, type Entry } from "../src/refresh.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const STATE = process.env.REFRESH_STATE ?? join(homedir(), ".box-bond-refresh.json");
const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v;
};

/** Everyone whose eligibility the auction depends on: label, and the address the compliance mirror knows them by. */
const PEOPLE: { label: string; address: string }[] = [
  { label: "boxbondseller", address: getIssuerAccount().address },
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
  for (const label of due) {
    try {
      execFileSync("npm", ["run", "ens:beacon-publish", "--", label], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: process.env });
      sent[label] = now;
      writeFileSync(STATE, JSON.stringify(sent, null, 1), { mode: 0o600 });
      console.log(`republished ${label}`);
    } catch (e) {
      console.error(`republishing ${label} failed: ${(e as Error).message.split("\n")[0]}`);
      process.exitCode = 1;
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
