import { buildPrompt, parsePromptVersion, parseDecision, sha256, toBid, type BidContext } from "./decision.js";
import { decodeFacts, type EncodedFacts } from "./decisionLog.js";
import { factsHash, payersOf } from "./facts.js";

/**
 * Replays a published lender cycle from what is on the ledger alone. It re-derives everything that is deterministic:
 * the facts hash, the prompt hash, the parsed decision, the plan and the trusted-revenue sum, and checks the ORDER:
 * the decision's last chunk reached consensus before the bid transaction did. It cannot re-run the model (a model call is
 * not reproducible), and it cannot re-fetch the queries (the ledger has moved on): their hashes attest what was seen then.
 */
export interface TopicMessage {
  sequence_number: number;
  consensus_timestamp: string;
  message: string; // base64
  chunk_info?: { initial_transaction_id: { account_id: string; transaction_valid_start: string }; number: number; total: number } | null;
}

export interface Record_ {
  firstSequence: number;
  /** Consensus time of the last chunk, as "seconds.nanos". */
  consensusTimestamp: string;
  body: Record<string, any>;
}

/** Joins the chunks of each message into one record; incomplete messages are skipped. Unreadable JSON is skipped. */
export function reassemble(messages: TopicMessage[]): Record_[] {
  const groups = new Map<string, TopicMessage[]>();
  for (const m of messages) {
    const key = m.chunk_info ? `${m.chunk_info.initial_transaction_id.account_id}@${m.chunk_info.initial_transaction_id.transaction_valid_start}` : `single:${m.sequence_number}`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const out: Record_[] = [];
  for (const parts of groups.values()) {
    const total = parts[0].chunk_info?.total ?? 1;
    if (parts.length !== total) continue;
    parts.sort((a, b) => (a.chunk_info?.number ?? 1) - (b.chunk_info?.number ?? 1));
    try {
      const text = parts.map((p) => Buffer.from(p.message, "base64").toString("utf8")).join("");
      out.push({ firstSequence: parts[0].sequence_number, consensusTimestamp: parts[parts.length - 1].consensus_timestamp, body: JSON.parse(text) });
    } catch {
      continue;
    }
  }
  return out.sort((a, b) => a.firstSequence - b.firstSequence);
}

/** "1796376195.603274367" as a comparable BigInt of nanoseconds. */
export const nanos = (t: string): bigint => {
  const [s, n = "0"] = t.split(".");
  return BigInt(s) * 1_000_000_000n + BigInt(n.padEnd(9, "0").slice(0, 9));
};

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export function verifyCycle(o: {
  facts: Record_;
  decision: Record_;
  outcome?: Record_;
  /** Consensus time of the bid transaction named in the outcome, from the mirror node. */
  bidConsensusTimestamp?: string;
}): Check[] {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  const f = o.facts.body;
  const d = o.decision.body;

  let factsJson = "";
  let factsObj: Record<string, unknown> = {};
  try {
    factsJson = decodeFacts(f as unknown as EncodedFacts);
    factsObj = JSON.parse(factsJson);
  } catch (e) {
    add("facts decode", false, (e as Error).message);
    return checks;
  }
  add("facts hash matches the facts message", sha256(factsJson) === f.factsSha256, `${sha256(factsJson).slice(0, 16)}… vs ${String(f.factsSha256).slice(0, 16)}…`);
  add("decision refers to the same facts", d.factsSha256 === f.factsSha256 && String(d.factsSequence) === String(o.facts.firstSequence), `facts #${o.facts.firstSequence}`);
  add("facts reached consensus before the decision", nanos(o.facts.consensusTimestamp) < nanos(o.decision.consensusTimestamp), `${o.facts.consensusTimestamp} < ${o.decision.consensusTimestamp}`);

  const lastAttempt = (d.attempts as Array<{ promptSha256: string; error?: string }>).at(-1);
  const accepted = (d.attempts as Array<{ error?: string }>).filter((a) => !a.error).length === 1 && !(d.attempts as Array<{ error?: string }>).at(-1)?.error;
  const { base: version, variant } = parsePromptVersion(String(d.promptVersion));
  let prompts: string[];
  try {
    prompts = [buildPrompt(factsObj, undefined, variant, version)];
  } catch (e) {
    add("prompt hash matches the prompt rebuilt from the facts", false, (e as Error).message);
    return checks;
  }
  const retryPrompts = (d.attempts as Array<{ error?: string }>).slice(0, -1).map((a) => a.error).filter(Boolean) as string[];
  // the prompt of the final attempt: the first attempt's prompt, or the retry prompt carrying the previous rejection
  const finalPrompt = retryPrompts.length > 0 ? buildPrompt(factsObj, retryPrompts[retryPrompts.length - 1], variant, version) : prompts[0];
  add("prompt hash matches the prompt rebuilt from the facts", lastAttempt?.promptSha256 === sha256(finalPrompt), `${String(lastAttempt?.promptSha256).slice(0, 16)}…`);

  if (d.decision) {
    let reparsed = null as ReturnType<typeof parseDecision> | null;
    try {
      reparsed = parseDecision(String(d.modelOutput), payersOf(factsObj));
    } catch (e) {
      add("logged model answer parses to a valid decision", false, (e as Error).message);
    }
    if (reparsed) {
      const same = JSON.stringify(JSON.parse(JSON.stringify(reparsed, (_k, v) => (typeof v === "bigint" ? v.toString() : v)))) === JSON.stringify(d.decision);
      add("logged decision equals the parse of the logged model answer", same, accepted ? "" : "after a retry");
      const a = factsObj.auction as Record<string, string>;
      const ctx: BidContext = { q96: BigInt(a.q96), tokenUnit: BigInt(a.tokenUnitRaw), floorPriceQ96: BigInt(a.floorPriceQ96), tickSpacingQ96: BigInt(a.tickSpacingQ96), clearingPriceQ96: BigInt(a.clearingPriceQ96) };
      const plan = toBid(reparsed, ctx);
      const planJson = JSON.stringify(JSON.parse(JSON.stringify(plan, (_k, v) => (typeof v === "bigint" ? v.toString() : v))));
      add("plan equals the bid recomputed from the decision and the facts", planJson === JSON.stringify(d.plan), planJson.slice(0, 90));
      const totals = (factsObj.revenue as { totalsByPayer: Record<string, { sumTinybar: string }> }).totalsByPayer;
      const trusted = reparsed.payerAssessments.filter((x) => x.independent).map((x) => x.account);
      const sum = trusted.reduce((n, acc) => n + BigInt(totals[acc].sumTinybar), 0n).toString();
      add("trusted revenue equals the sum over payers called independent", d.trustedRevenue?.tinybar === sum, `${sum} tinybar over ${trusted.length} payer(s)`);
    }
  }

  if (o.outcome) {
    add("outcome points at this decision", String(o.outcome.body.decisionSequence) === String(o.decision.firstSequence), `decision #${o.decision.firstSequence}`);
    const bid = o.outcome.body.bid as { txHash: string } | null;
    if (bid && bid.txHash) {
      if (!o.bidConsensusTimestamp) add("decision reached consensus before the bid transaction", false, "bid transaction time not provided");
      else add("decision reached consensus before the bid transaction", nanos(o.decision.consensusTimestamp) < nanos(o.bidConsensusTimestamp), `${o.decision.consensusTimestamp} < ${o.bidConsensusTimestamp} (${bid.txHash.slice(0, 12)}…)`);
    }
  }
  return checks;
}

export { factsHash };
