import { createHash } from "node:crypto";
import type { Cost, CostLedger } from "./costs.js";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** A fetch that pays: on a 402 it signs a payment and retries. The real one wraps an x402 client; tests pass a stand-in. */
export type PayingFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface BuyInputOptions {
  pay: PayingFetch;
  costs: CostLedger;
  endpoint: string;
  model: string;
  prompt: string;
  purpose: string;
  /** What the box is willing to pay, pinned: any other asset or network is refused before a payment is made. */
  allowed: { network: string; asset: string; maxPerPayment: bigint; budget: bigint };
  maxTokens?: number;
  now?: () => number;
  /** How many more times to ask after the seller answers 429, 502 or 503 (default 2). Those answers carry no charge:
   * measured on Hedera testnet, 6 failed calls left no USDC debit while 13 successful ones matched 13 debits exactly. */
  retries?: number;
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Statuses a seller sends when its upstream is busy; asking again later is the right answer to them. */
export const RETRYABLE_SELLER_STATUS = new Set([429, 502, 503]);

export interface BoughtInput {
  output: string;
  cost: Cost;
  /** What the seller said about how the completion ended (finish reason, token usage), for diagnosing an empty answer. Not part of the cost record. */
  meta: { finishReason: string | null; usage: unknown };
}

/** The payment-response header an x402 seller sends back: base64 JSON with the settlement transaction and payer. */
export function parsePaymentResponse(header: string | null): { success: boolean; transaction: string; network: string; payer: string } {
  if (!header) throw new Error("the seller sent no payment-response header, so the payment cannot be traced");
  const j = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as Record<string, unknown>;
  if (j.success !== true || typeof j.transaction !== "string" || j.transaction === "") throw new Error(`the payment was not confirmed: ${JSON.stringify(j).slice(0, 200)}`);
  return { success: true, transaction: j.transaction, network: String(j.network ?? ""), payer: String(j.payer ?? "") };
}

/** The 402 the seller answers an unpaid request with: what it asks, decoded from the payment-required header. */
export function parsePaymentRequired(header: string | null): { network: string; asset: string; amount: string; payTo: string } {
  if (!header) throw new Error("the seller's 402 carries no payment-required header");
  const j = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as { accepts?: Array<Record<string, string>> };
  const a = j.accepts?.[0];
  if (!a) throw new Error("the seller's 402 offers no payment option");
  return { network: a.network, asset: a.asset, amount: a.amount, payTo: a.payTo };
}

/**
 * Buys one completion from a paid endpoint and records what it cost. The budget is checked against what the ledger says was
 * already spent BEFORE anything is sent, and the price the seller asks is checked against the pinned asset and per-payment
 * cap by a first, unpaid request, so a seller that changes its price or asset gets nothing from the box.
 */
export async function buyInput(o: BuyInputOptions): Promise<BoughtInput> {
  const spent = o.costs.spent(o.allowed.network, o.allowed.asset);
  if (spent >= o.allowed.budget) throw new Error(`the input budget is used up (${spent} of ${o.allowed.budget})`);

  const body = JSON.stringify({ model: o.model, messages: [{ role: "user", content: o.prompt }], max_tokens: o.maxTokens ?? 64 });
  const init: RequestInit = { method: "POST", headers: { "content-type": "application/json" }, body };

  // Ask the price first, without paying.
  const quote = await fetch(o.endpoint, init);
  if (quote.status !== 402) throw new Error(`expected a 402 price quote, got HTTP ${quote.status}`);
  const ask = parsePaymentRequired(quote.headers.get("payment-required"));
  if (ask.network !== o.allowed.network || ask.asset !== o.allowed.asset) throw new Error(`the seller asks for ${ask.asset} on ${ask.network}; only ${o.allowed.asset} on ${o.allowed.network} is allowed`);
  const price = BigInt(ask.amount);
  if (price > o.allowed.maxPerPayment) throw new Error(`the seller asks ${price}, over the per-payment cap ${o.allowed.maxPerPayment}`);
  if (spent + price > o.allowed.budget) throw new Error(`paying ${price} would pass the budget (${spent} spent of ${o.allowed.budget})`);

  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let res = await o.pay(o.endpoint, init);
  for (let n = 0; n < (o.retries ?? 2) && RETRYABLE_SELLER_STATUS.has(res.status); n++) {
    await res.text();
    await sleep(o.retryDelayMs ?? 8000);
    res = await o.pay(o.endpoint, init);
  }
  if (res.status !== 200) throw new Error(`the seller answered HTTP ${res.status} after payment was attempted: ${(await res.text()).slice(0, 200)}`);
  const settled = parsePaymentResponse(res.headers.get("payment-response"));
  const json = (await res.json()) as { choices?: Array<{ message?: { content?: string }; finish_reason?: string }>; usage?: unknown };
  const output = json.choices?.[0]?.message?.content;
  if (typeof output !== "string") throw new Error("the seller's answer has no completion text");

  const cost: Cost = {
    v: 1,
    ts: (o.now ?? (() => Math.floor(Date.now() / 1000)))(),
    counterparty: new URL(o.endpoint).host,
    payTo: ask.payTo,
    network: ask.network,
    asset: ask.asset,
    amount: ask.amount,
    paymentTx: settled.transaction,
    model: o.model,
    promptSha256: sha256(o.prompt),
    outputSha256: sha256(output),
    purpose: o.purpose,
  };
  o.costs.append(cost);
  return { output, cost, meta: { finishReason: json.choices?.[0]?.finish_reason ?? null, usage: json.usage ?? null } };
}
