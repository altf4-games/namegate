// Replays the published decision cycles of a lender agent from the mirror node alone (no keys, no env needed).
//
//   npm run box:verify -- <topicId>          every cycle on the topic
//   npm run box:verify -- a|b                the topic saved by box:lender for that agent
//
// For each cycle it re-derives the facts hash, the prompt hash, the parsed decision, the plan and the trusted-revenue sum,
// and checks that the decision reached consensus before the bid transaction did (see box/agent/verify.ts for what it cannot do).

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { reassemble, verifyCycle, type TopicMessage, type Record_ } from "../agent/verify.js";

const MIRROR = process.env.MIRROR_URL ?? "https://testnet.mirrornode.hedera.com";
const here = fileURLToPath(new URL(".", import.meta.url));

async function topicMessages(topic: string): Promise<TopicMessage[]> {
  const out: TopicMessage[] = [];
  let next: string | null = `/api/v1/topics/${topic}/messages?limit=100&order=asc`;
  while (next) {
    const r = await fetch(MIRROR + next);
    if (!r.ok) throw new Error(`mirror ${r.status} for ${next}`);
    const j = (await r.json()) as { messages: TopicMessage[]; links?: { next?: string | null } };
    out.push(...j.messages);
    next = j.links?.next ?? null;
  }
  return out;
}

async function bidTimestamp(evmHash: string): Promise<string | undefined> {
  const r = await fetch(`${MIRROR}/api/v1/contracts/results/${evmHash}`);
  if (!r.ok) return undefined;
  return ((await r.json()) as { timestamp?: string }).timestamp;
}

async function main() {
  const arg = process.argv[2];
  if (!arg) throw new Error("usage: box:verify -- <topicId>|a|b");
  let topic = arg;
  if (arg === "a" || arg === "b") {
    const f = join(here, "..", "agent-state", `${arg === "a" ? "lendera" : "lenderb"}-topic.txt`);
    if (!existsSync(f)) throw new Error(`no saved topic at ${f}`);
    topic = readFileSync(f, "utf8").trim();
  }
  const recs = reassemble(await topicMessages(topic));
  console.log(`topic ${topic}: ${recs.length} complete record(s)`);
  let bad = 0;
  let cycles = 0;
  const byFirst = new Map<number, Record_>(recs.map((r) => [r.firstSequence, r]));
  for (const outcome of recs.filter((r) => r.body.type === "lender-outcome")) {
    const decision = byFirst.get(Number(outcome.body.decisionSequence));
    const facts = decision ? byFirst.get(Number(decision.body.factsSequence)) : undefined;
    if (!decision || !facts) {
      console.log(`outcome #${outcome.firstSequence}: its decision or facts record is missing`);
      bad++;
      continue;
    }
    cycles++;
    const bid = outcome.body.bid as { txHash: string } | null;
    const bidTs = bid?.txHash ? await bidTimestamp(bid.txHash) : undefined;
    console.log(`\ncycle: facts #${facts.firstSequence} → decision #${decision.firstSequence} → outcome #${outcome.firstSequence}${bid?.txHash ? `, bid ${bid.txHash}` : ", no bid sent"}`);
    for (const c of verifyCycle({ facts, decision, outcome, bidConsensusTimestamp: bidTs })) {
      console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
      if (!c.ok) bad++;
    }
  }
  console.log(`\n${cycles} cycle(s), ${bad} failed check(s)`);
  process.exit(bad === 0 && cycles > 0 ? 0 : 1);
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
