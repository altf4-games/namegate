import { reassemble, verifyCycle, type Check, type Record_, type TopicMessage } from "./verify.js";

export interface ReplayedCycle {
  facts: Record_;
  decision: Record_;
  outcome: Record_;
  bidTx: string | null;
  bidConsensusTimestamp?: string;
  checks: Check[];
}

const b64bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * Replays every decision cycle on a lender agent's topic from the mirror node alone: the same checks as `npm run box:verify`.
 * `preload` is given every gzipped facts payload before the checks run (the browser decompresses asynchronously; node needs nothing).
 */
export async function replayTopic(
  fetchFn: typeof fetch,
  mirror: string,
  topic: string,
  opts: { preload?: (gz: Uint8Array) => Promise<void>; maxPages?: number } = {},
): Promise<{ cycles: ReplayedCycle[]; problems: string[] }> {
  const msgs: TopicMessage[] = [];
  let next: string | null = `/api/v1/topics/${topic}/messages?limit=100&order=asc`;
  for (let i = 0; i < (opts.maxPages ?? 20) && next; i++) {
    const r = await fetchFn(mirror + next);
    if (!r.ok) throw new Error(`mirror ${r.status} for ${next}`);
    const j = (await r.json()) as { messages: TopicMessage[]; links?: { next?: string | null } };
    msgs.push(...j.messages);
    next = j.links?.next ?? null;
  }
  const recs = reassemble(msgs);
  if (opts.preload) for (const r of recs) if (r.body.type === "lender-facts" && r.body.encoding === "gzip+base64") await opts.preload(b64bytes(String(r.body.payload)));
  const byFirst = new Map(recs.map((r) => [r.firstSequence, r]));
  const cycles: ReplayedCycle[] = [];
  const problems: string[] = [];
  for (const outcome of recs.filter((r) => r.body.type === "lender-outcome")) {
    const decision = byFirst.get(Number(outcome.body.decisionSequence));
    const facts = decision ? byFirst.get(Number(decision.body.factsSequence)) : undefined;
    if (!decision || !facts) {
      problems.push(`outcome #${outcome.firstSequence}: its decision or facts record is missing`);
      continue;
    }
    const bid = outcome.body.bid as { txHash: string } | null;
    let bidConsensusTimestamp: string | undefined;
    if (bid?.txHash) {
      const r = await fetchFn(`${mirror}/api/v1/contracts/results/${bid.txHash}`);
      if (r.ok) bidConsensusTimestamp = ((await r.json()) as { timestamp?: string }).timestamp;
    }
    cycles.push({ facts, decision, outcome, bidTx: bid?.txHash || null, bidConsensusTimestamp, checks: verifyCycle({ facts, decision, outcome, bidConsensusTimestamp }) });
  }
  return { cycles, problems };
}
