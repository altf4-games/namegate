// Reads TpmTrust events from the mirror node. The challenger and an auditor use this instead of trusting the
// box: everything they act on (the EK modulus, the credential, the revealed secret and seed) comes from chain.

import { decodeEventLog, toEventSelector, type Hex } from "viem";
import { MIRROR_NODE_TESTNET } from "./constants.js";
import { trustAbi } from "./trust.js";

type EventName = "EkVerified" | "Challenged" | "Bound" | "SeedRevealed" | "Pledged" | "BatchSettled";

interface MirrorLog { data: Hex; topics: Hex[]; transaction_hash: Hex }

const pad32 = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

/** Events of one name, optionally filtered on the first indexed argument, decoded with the contract ABI. */
export async function readEvents(address: `0x${string}`, name: EventName, topic1?: Hex | bigint, waitSeconds = 60) {
  const abiItem = trustAbi.find((i) => i.type === "event" && i.name === name);
  if (!abiItem || abiItem.type !== "event") throw new Error(`unknown event ${name}`);
  const topic0 = toEventSelector(abiItem);
  const t1 = typeof topic1 === "bigint" ? pad32(topic1) : topic1;
  const url = `${MIRROR_NODE_TESTNET}/contracts/${address}/results/logs?topic0=${topic0}${t1 ? `&topic1=${t1}` : ""}&order=asc&limit=100`;
  for (let waited = 0; ; waited += 3) {
    const res = await fetch(url);
    if (res.ok) {
      const body = (await res.json()) as { logs: MirrorLog[] };
      if (body.logs.length > 0 || waited >= waitSeconds) {
        return body.logs.map((l) => ({
          txHash: l.transaction_hash,
          ...decodeEventLog({ abi: trustAbi, data: l.data, topics: l.topics as [Hex, ...Hex[]] }),
        }));
      }
    }
    if (waited >= waitSeconds) return [];
    await new Promise((r) => setTimeout(r, 3000));
  }
}
