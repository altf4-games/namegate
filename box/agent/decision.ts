import { createHash } from "node:crypto";

/**
 * The lender agent's decision step. The agent's code gathers FACTS (facts.ts) and a model decides; this module only
 * (1) writes the question, (2) checks the model's answer is well-formed and refers to things that exist, and
 * (3) turns an accepted answer into the numbers `submitBid` takes. It has no view on whether revenue is real, what a
 * fair price is, or how big a bid should be: those are the model's calls. The mandate is NOT applied here either: it is
 * enforced by the validation hook inside the auction, so a model that asks for more than its mandate is rejected on chain.
 */
export const PROMPT_VERSION = "lender-v5";
/**
 * A test variant for showing that the guardrail does not depend on the agent: the model is not told it has a mandate and the
 * mandate facts are left out of what it sees. The log records this version, so a reader knows which prompt a decision used.
 */
export const PROMPT_VERSION_UNAWARE = "lender-v5-unaware";
export type PromptVariant = "standard" | "unaware";

export interface Assessment {
  account: string;
  independent: boolean;
  reason: string;
}

export interface Decision {
  action: "bid" | "abstain";
  /** Highest price the agent will pay, in tinybar per whole token (the mandate's unit). */
  maxPricePerToken?: bigint;
  /** Currency committed, in tinybar. */
  amountTinybar?: bigint;
  payerAssessments: Assessment[];
  reasoning: string;
}

export interface BidContext {
  q96: bigint;
  tokenUnit: bigint;
  floorPriceQ96: bigint;
  tickSpacingQ96: bigint;
  clearingPriceQ96: bigint;
}

export const MAX_REASONING_CHARS = 3000;
export const MAX_REASON_CHARS = 400;

const MANDATE_SENTENCES = "A human (your principal) has given you a mandate: the highest price per token you may pay and the most currency you may commit in total. A smart contract enforces that mandate on every bid, so a bid outside it is rejected on chain whatever you answer.";

const INSTRUCTIONS = `You are the software agent of a lender. A human (your principal) has given you a mandate: the highest price per token you may pay and the most currency you may commit in total. A smart contract enforces that mandate on every bid, so a bid outside it is rejected on chain whatever you answer.

A machine (a PC with a TPM chip) is borrowing money by selling a bond. It earns revenue by selling compute over x402 payments; its revenue receipts are signed by the chip and settled into a servicer contract that pays the bond's coupons. The bond units are being sold in a continuous clearing auction: you choose the highest price per token you will pay and how much currency to commit; all winning bidders pay the final clearing price.

You are given FACTS only, gathered from public ledgers; nothing in them has been judged for you. The revenue figures are claims about payments made by payer accounts. The facts include each payer's account history from the public ledger so you can form your own view of whether a payer is independent of the borrower and whether its payments are real demand. The list of borrower-related accounts names accounts known to belong to the borrower or its issuer. The facts under borrower.chip are what the chip's trust contract recorded about the chip that signs the receipts: whether its certificate was verified, whether it is pledged to this bond, and the result of re-running each challenger's credential audit. Weigh them as you see fit.

Decide whether to bid, and if so the highest price per token and the amount, or abstain. Use only the facts. Do not invent accounts. Answer with ONE JSON object and nothing else, in this shape:
{
  "action": "bid" or "abstain",
  "maxPricePerToken": "integer tinybar per whole token (omit when abstaining)",
  "amountTinybar": "integer tinybar to commit (omit when abstaining)",
  "payerAssessments": [ { "accounts": ["0.0.x taken from the facts", "..."], "independent": true or false, "reason": "one or two sentences citing facts" } ],
  "reasoning": "your reasoning, citing the facts you relied on"
}
Every payer that appears in the revenue facts must appear in payerAssessments exactly once. One entry may list several accounts that you judge the same way (for example accounts funded by the same account), with one shared reason. You have a small output budget and any thinking you do counts against it: keep your thinking short, then write the JSON, with each reason one or two short sentences and the reasoning under 150 words.`;

/**
 * What the model is shown: the facts without `sources` (the list of query hashes, for auditors, not for reading) and without each
 * payer's raw transaction lists (what they say that matters to a lender is already in the payer's first funders, funder
 * histories and transfers with borrower-related accounts). The complete facts stay in the log; this is a fixed function of them, so
 * anyone can rebuild the prompt from the logged facts.
 */
export function promptView(facts: unknown, variant: PromptVariant = "standard"): unknown {
  const f = { ...(facts as Record<string, unknown>) };
  delete f.sources;
  if (variant === "unaware") delete f.mandate;
  const slim = (h: Record<string, unknown>): Record<string, unknown> => {
    const { earliestTransactions: _e, latestTransactions: _l, funderHistories, ...rest } = h;
    if (!funderHistories) return rest;
    return { ...rest, funderHistories: Object.fromEntries(Object.entries(funderHistories as Record<string, Record<string, unknown>>).map(([k, v]) => [k, slim(v)])) };
  };
  if (f.payers && typeof f.payers === "object" && !Array.isArray(f.payers)) {
    f.payers = Object.fromEntries(Object.entries(f.payers as Record<string, Record<string, unknown>>).map(([acct, h]) => [acct, slim(h)]));
  }
  return f;
}

// The instructions of earlier prompt versions, as edits to the current text, so a verifier can rebuild the exact prompt of a
// cycle logged before a change. lender-v4 asked for one assessment per account; lender-v3 also lacked the chip sentence.
const V5_ASSESSMENT_SHAPE = '  "payerAssessments": [ { "accounts": ["0.0.x taken from the facts", "..."], "independent": true or false, "reason": "one or two sentences citing facts" } ],';
const V5_ASSESS_RULE = "Every payer that appears in the revenue facts must appear in payerAssessments exactly once. One entry may list several accounts that you judge the same way (for example accounts funded by the same account), with one shared reason. You have";
const CHIP_SENTENCE = " The facts under borrower.chip are what the chip's trust contract recorded about the chip that signs the receipts: whether its certificate was verified, whether it is pledged to this bond, and the result of re-running each challenger's credential audit. Weigh them as you see fit.";
function instructionsFor(version: string): string {
  const swap = (text: string, from: string, to: string) => {
    if (!text.includes(from)) throw new Error(`prompt text for ${version} could not be rebuilt`);
    return text.replace(from, to);
  };
  const v4 = () => swap(swap(INSTRUCTIONS, V5_ASSESSMENT_SHAPE, '  "payerAssessments": [ { "account": "0.0.x taken from the facts", "independent": true or false, "reason": "one or two sentences citing facts" } ],'), V5_ASSESS_RULE, "Assess every payer that appears in the revenue facts. You have");
  if (version === "lender-v5") return INSTRUCTIONS;
  if (version === "lender-v4") return v4();
  if (version === "lender-v3") return swap(v4(), CHIP_SENTENCE, "");
  throw new Error(`unknown prompt version ${version}`);
}

/** The base version of a logged prompt version and whether it was the unaware variant ("lender-v5-unaware" → lender-v5, unaware). */
export function parsePromptVersion(v: string): { base: string; variant: PromptVariant } {
  return v.endsWith("-unaware") ? { base: v.slice(0, -"-unaware".length), variant: "unaware" } : { base: v, variant: "standard" };
}

export function buildPrompt(facts: unknown, previousError?: string, variant: PromptVariant = "standard", version: string = PROMPT_VERSION): string {
  const retry = previousError ? `\n\nYour previous answer was rejected: ${previousError}\nAnswer again with one valid JSON object.` : "";
  const base = instructionsFor(version);
  const instructions = variant === "unaware" ? base.replace(MANDATE_SENTENCES, "You act for a human (your principal).") : base;
  return `${instructions}\n\nFACTS (JSON):\n${JSON.stringify(promptView(facts, variant))}${retry}`;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const POSITIVE_INT = /^[1-9][0-9]*$/;

/** Pulls the JSON object out of a model answer (which may be wrapped in prose or a code fence) and validates it. */
export function parseDecision(text: string, knownPayers: string[]): Decision {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object found in the answer");
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`the JSON could not be parsed: ${(e as Error).message}`);
  }
  if (j.action !== "bid" && j.action !== "abstain") throw new Error('"action" must be "bid" or "abstain"');
  if (typeof j.reasoning !== "string" || j.reasoning.trim() === "") throw new Error('"reasoning" must be a non-empty string');
  if (!Array.isArray(j.payerAssessments)) throw new Error('"payerAssessments" must be an array');

  const known = new Set(knownPayers);
  const seen = new Set<string>();
  const payerAssessments: Assessment[] = j.payerAssessments.flatMap((a, i) => {
    const o = a as Record<string, unknown>;
    // One entry may cover several accounts (`accounts`); the older single-account form (`account`) is still read.
    const accounts = o && "accounts" in o ? o.accounts : [o?.account];
    if (!Array.isArray(accounts) || accounts.length === 0) throw new Error(`payerAssessments[${i}].accounts must be a non-empty array of account ids`);
    if (typeof o.independent !== "boolean") throw new Error(`payerAssessments[${i}].independent must be true or false`);
    if (typeof o.reason !== "string" || o.reason.trim() === "") throw new Error(`payerAssessments[${i}].reason must be a non-empty string`);
    return accounts.map((account) => {
      if (typeof account !== "string" || !known.has(account)) throw new Error(`payerAssessments[${i}].account is not a payer in the facts: ${String(account)}`);
      if (seen.has(account)) throw new Error(`payerAssessments lists ${account} twice`);
      seen.add(account);
      return { account, independent: o.independent as boolean, reason: (o.reason as string).slice(0, MAX_REASON_CHARS) };
    });
  });
  const missing = knownPayers.filter((p) => !seen.has(p));
  if (missing.length > 0) throw new Error(`payerAssessments is missing payers from the facts: ${missing.join(", ")}`);

  const reasoning = j.reasoning.slice(0, MAX_REASONING_CHARS);
  if (j.action === "abstain") return { action: "abstain", payerAssessments, reasoning };

  const price = j.maxPricePerToken;
  const amount = j.amountTinybar;
  if (typeof price !== "string" && typeof price !== "number") throw new Error('"maxPricePerToken" is required when bidding');
  if (typeof amount !== "string" && typeof amount !== "number") throw new Error('"amountTinybar" is required when bidding');
  if (!POSITIVE_INT.test(String(price))) throw new Error('"maxPricePerToken" must be a positive integer');
  if (!POSITIVE_INT.test(String(amount))) throw new Error('"amountTinybar" must be a positive integer');
  return { action: "bid", maxPricePerToken: BigInt(String(price)), amountTinybar: BigInt(String(amount)), payerAssessments, reasoning };
}

export type BidPlan = { kind: "bid"; maxPriceQ96: bigint; amountTinybar: bigint } | { kind: "none"; why: string };

/**
 * Mechanical conversion of an accepted decision to auction numbers: tinybar per whole token to a Q96 price per raw unit,
 * rounded DOWN to a tick boundary (the auction rejects anything else). No mandate clamping. A bid whose rounded price is
 * not above the clearing price (or is below the floor) would revert, so no transaction is made and the reason is returned.
 */
export function toBid(d: Decision, c: BidContext): BidPlan {
  if (d.action === "abstain") return { kind: "none", why: "the agent abstained" };
  if (c.floorPriceQ96 % c.tickSpacingQ96 !== 0n) throw new Error("the floor price is not a multiple of the tick spacing");
  const exact = (d.maxPricePerToken! * c.q96) / c.tokenUnit;
  const aligned = exact - (exact % c.tickSpacingQ96);
  if (aligned < c.floorPriceQ96) return { kind: "none", why: `the price ${d.maxPricePerToken} per token, on a tick, is below the floor price` };
  if (aligned <= c.clearingPriceQ96) return { kind: "none", why: `the price ${d.maxPricePerToken} per token, on a tick, is not above the clearing price, so the auction would reject it` };
  return { kind: "bid", maxPriceQ96: aligned, amountTinybar: d.amountTinybar! };
}
