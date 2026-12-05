import { buildPrompt, PROMPT_VERSION, PROMPT_VERSION_UNAWARE, type PromptVariant, parseDecision, sha256, toBid, type BidContext, type BidPlan, type Decision } from "./decision.js";
import { DecisionLog, encodeFacts } from "./decisionLog.js";
import { factsHash, payersOf } from "./facts.js";

export const MODEL_ATTEMPTS = 2;

export interface ModelAnswer {
  output: string;
  model: string;
  /** The x402 payment that bought this answer, so the agent's own spending is traceable too. */
  paymentTx: string;
}

export interface BidResult {
  hash: string;
  status: "success" | "reverted" | "not sent" | "refused in simulation";
  revert?: string;
  gasUsed?: string;
}

export interface LenderDeps {
  agent: string;
  gather(): Promise<Record<string, unknown>>;
  ask(prompt: string): Promise<ModelAnswer>;
  log: DecisionLog;
  bid(plan: { maxPriceQ96: bigint; amountTinybar: bigint }): Promise<BidResult>;
  /** Asks the auction what it would do with the bid, without sending it (a mirror-node eth_call). A refused bid still
   * costs gas on Hedera (at least 80% of its limit), so a bid the auction or its hook would refuse is not sent. */
  simulate?(plan: { maxPriceQ96: bigint; amountTinybar: bigint }): Promise<{ accepted: boolean; reason?: string }>;
  now(): number;
  /** "unaware" hides the mandate from the model (a labelled test of the on-chain guardrail); default "standard". */
  variant?: PromptVariant;
}

export interface LenderRun {
  decision: Decision | null;
  plan: BidPlan | null;
  bid: BidResult | null;
  factsSequence: string;
  decisionSequence: string;
  outcomeSequence: string;
}

const bidContext = (facts: Record<string, unknown>): BidContext => {
  const a = facts.auction as Record<string, string>;
  return { q96: BigInt(a.q96), tokenUnit: BigInt(a.tokenUnitRaw), floorPriceQ96: BigInt(a.floorPriceQ96), tickSpacingQ96: BigInt(a.tickSpacingQ96), clearingPriceQ96: BigInt(a.clearingPriceQ96) };
};

/** Sum of the receipts of the payers the model called independent. Arithmetic on the facts, not a view of its own. */
function trustedRevenue(facts: Record<string, unknown>, d: Decision): { accounts: string[]; tinybar: string } {
  const totals = (facts.revenue as { totalsByPayer: Record<string, { sumTinybar: string }> }).totalsByPayer;
  const accounts = d.payerAssessments.filter((a) => a.independent).map((a) => a.account);
  return { accounts, tinybar: accounts.reduce((n, a) => n + BigInt(totals[a].sumTinybar), 0n).toString() };
}

const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

/**
 * One decision cycle: gather facts, publish them, ask the model, publish the decision, and only then bid.
 * If either publication fails nothing is bid. Whatever happens afterwards is published as an outcome message.
 */
export async function runLender(d: LenderDeps): Promise<LenderRun> {
  const facts = await d.gather();
  const factsJson = JSON.stringify(facts);
  const factsSha = factsHash(facts);
  const enc = encodeFacts(factsJson);
  const factsMsg = await d.log.post({ v: 1, type: "lender-facts", agent: d.agent, atS: d.now(), factsSha256: factsSha, ...enc });

  const payers = payersOf(facts);
  const attempts: Array<{ promptSha256: string; outputSha256: string; paymentTx: string; model: string; error?: string }> = [];
  let decision: Decision | null = null;
  let accepted: ModelAnswer | null = null;
  let lastError: string | undefined;
  let promptSha = "";
  for (let i = 0; i < MODEL_ATTEMPTS && !decision; i++) {
    const prompt = buildPrompt(facts, lastError, d.variant);
    promptSha = sha256(prompt);
    const answer = await d.ask(prompt);
    try {
      decision = parseDecision(answer.output, payers);
      accepted = answer;
      attempts.push({ promptSha256: promptSha, outputSha256: sha256(answer.output), paymentTx: answer.paymentTx, model: answer.model });
    } catch (e) {
      lastError = (e as Error).message;
      attempts.push({ promptSha256: promptSha, outputSha256: sha256(answer.output), paymentTx: answer.paymentTx, model: answer.model, error: lastError });
    }
  }

  const plan: BidPlan | null = decision ? toBid(decision, bidContext(facts)) : null;
  const decisionMsg = await d.log.post({
    v: 1, type: "lender-decision", agent: d.agent, atS: d.now(), factsSequence: factsMsg.sequence, factsSha256: factsSha,
    promptVersion: d.variant === "unaware" ? PROMPT_VERSION_UNAWARE : PROMPT_VERSION, promptSha256: promptSha, attempts,
    modelOutput: accepted ? accepted.output.slice(0, 6000) : null,
    decision: decision ? JSON.parse(JSON.stringify(decision, replacer)) : null,
    trustedRevenue: decision ? trustedRevenue(facts, decision) : null,
    plan: plan ? JSON.parse(JSON.stringify(plan, replacer)) : null,
    error: decision ? null : `no valid answer after ${MODEL_ATTEMPTS} attempts: ${lastError}`,
  });

  let bid: BidResult | null = null;
  if (plan?.kind === "bid") {
    const ask = { maxPriceQ96: plan.maxPriceQ96, amountTinybar: plan.amountTinybar };
    let refused: string | null = null;
    if (d.simulate) {
      try {
        const sim = await d.simulate(ask);
        if (!sim.accepted) refused = sim.reason ?? "no reason given";
      } catch {
        // A simulation that cannot answer decides nothing; the chain does.
        refused = null;
      }
    }
    if (refused !== null) bid = { hash: "", status: "refused in simulation", revert: refused };
    else try {
      bid = await d.bid(ask);
    } catch (e) {
      // The decision is already on the ledger; a bid that could not be sent (no funds, no network) must still get an outcome.
      bid = { hash: "", status: "not sent", revert: (e as Error).message.split("\n")[0].slice(0, 300) };
    }
  }
  const outcome = await d.log.post({
    v: 1, type: "lender-outcome", agent: d.agent, atS: d.now(), decisionSequence: decisionMsg.sequence,
    result: bid ? (bid.status === "success" ? "bid accepted" : bid.status === "not sent" ? "bid not sent" : bid.status === "refused in simulation" ? "refused in simulation" : "bid rejected") : "no bid",
    why: plan?.kind === "none" ? plan.why : decision ? null : "no valid decision",
    bid: bid ? { txHash: bid.hash, status: bid.status, revert: bid.revert ?? null, gasUsed: bid.gasUsed ?? null } : null,
  });
  return { decision, plan, bid, factsSequence: factsMsg.sequence, decisionSequence: decisionMsg.sequence, outcomeSequence: outcome.sequence };
}
