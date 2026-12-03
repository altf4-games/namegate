// Reads TpmTrust events from the mirror node. The challenger and an auditor use this instead of trusting the
// box: everything they act on (the EK modulus, the credential, the revealed secret and seed) comes from chain.

import { decodeEventLog, toEventSelector, type Abi, type Hex } from "viem";
import { MIRROR_NODE_ORIGIN } from "./constants.js";
import { trustAbi } from "./trust.js";

type EventName = "EkVerified" | "Challenged" | "Bound" | "SeedRevealed" | "Pledged" | "BatchSettled";

interface MirrorLog { data: Hex; topics: Hex[]; transaction_hash: Hex; timestamp: string }

const pad32 = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

/**
 * Events of one name, optionally filtered on the first indexed argument, decoded with the contract ABI.
 *
 * The mirror node refuses topic filters without a timestamp range ("Cannot search topics without a valid
 * timestamp range"), so this pages through all of the contract's logs and filters here. Fine for one contract
 * with a handful of events; revisit if a contract's log volume grows.
 */
export async function readEvents(address: `0x${string}`, name: EventName, topic1?: Hex | bigint, waitSeconds = 60) {
  const abiItem = trustAbi.find((i) => i.type === "event" && i.name === name);
  if (!abiItem || abiItem.type !== "event") throw new Error(`unknown event ${name}`);
  const topic0 = toEventSelector(abiItem);
  const t1 = (typeof topic1 === "bigint" ? pad32(topic1) : topic1)?.toLowerCase();

  for (let waited = 0; ; waited += 3) {
    const matches: MirrorLog[] = [];
    let next: string | null = `/contracts/${address}/results/logs?order=asc&limit=100`;
    while (next) {
      const res: Response = await fetch(`${MIRROR_NODE_ORIGIN}${next.startsWith("/api/v1") ? next : `/api/v1${next}`}`);
      if (!res.ok) throw new Error(`mirror node ${res.status}: ${await res.text()}`);
      const body = (await res.json()) as { logs: MirrorLog[]; links?: { next?: string | null } };
      for (const l of body.logs) {
        if (l.topics[0]?.toLowerCase() === topic0 && (!t1 || l.topics[1]?.toLowerCase() === t1)) matches.push(l);
      }
      next = body.links?.next ?? null;
    }
    if (matches.length > 0 || waited >= waitSeconds) {
      return matches.map((l) => ({
        txHash: l.transaction_hash,
        ...decodeEventLog({ abi: trustAbi, data: l.data, topics: l.topics as [Hex, ...Hex[]] }),
      }));
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/** Same as readEvents for any ABI (the servicer's events). Arguments come back as decoded by viem. */
export async function readEventsOf(
  abi: Abi,
  address: `0x${string}`,
  name: string,
  waitSeconds = 0,
): Promise<{ txHash: Hex; timestamp: string; eventName: string; args: Record<string, unknown> }[]> {
  const item = abi.find((i) => i.type === "event" && i.name === name);
  if (!item || item.type !== "event") throw new Error(`unknown event ${name}`);
  const topic0 = toEventSelector(item);
  for (let waited = 0; ; waited += 3) {
    const matches: MirrorLog[] = [];
    let next: string | null = `/contracts/${address}/results/logs?order=asc&limit=100`;
    while (next) {
      const res: Response = await fetch(`${MIRROR_NODE_ORIGIN}${next.startsWith("/api/v1") ? next : `/api/v1${next}`}`);
      if (!res.ok) throw new Error(`mirror node ${res.status}: ${await res.text()}`);
      const body = (await res.json()) as { logs: MirrorLog[]; links?: { next?: string | null } };
      for (const l of body.logs) if (l.topics[0]?.toLowerCase() === topic0) matches.push(l);
      next = body.links?.next ?? null;
    }
    if (matches.length > 0 || waited >= waitSeconds) {
      return matches.map((l) => {
        const d = decodeEventLog({ abi, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
        return { txHash: l.transaction_hash, timestamp: l.timestamp, eventName: String(d.eventName), args: (d.args ?? {}) as Record<string, unknown> };
      });
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}
