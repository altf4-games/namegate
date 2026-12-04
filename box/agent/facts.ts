import { createHash } from "node:crypto";
import type { ChipFacts } from "./chip.js";

/**
 * Gathers what a lender agent is shown: raw facts from public ledgers and contracts, each query recorded with the hash of
 * its answer. This module reaches NO conclusions. It computes sums and lists, never a verdict: no thresholds, no scores, no
 * "suspicious" flags. Whether a payer is independent of the borrower, and what the revenue is worth, is for the model to
 * say from these facts. (test/facts.test.ts scans this file's source for that.)
 */

export interface FactsConfig {
  agent: { name: string; evmAddress: string; hederaAccount: string; ensName: string };
  /** Contracts and the ledger topic. */
  servicer: string;
  bond: string;
  auction: string;
  ledgerTopic: string;
  mirrorOrigin: string;
}

export interface ChainReader {
  blockNumber(): Promise<bigint>;
  servicer(addr: string): Promise<Record<string, string | boolean>>;
  bond(addr: string): Promise<Record<string, string>>;
  auction(addr: string): Promise<Record<string, string>>;
  mandateOnChain(agentEvm: string): Promise<{ set: boolean; maxPricePerToken: string; maxExposure: string }>;
  hookSpent(auctionHook: string, agentEvm: string): Promise<string>;
  hookOf(auction: string): Promise<string>;
  /** The RevenueBackedHook's limit (null when the auction's hook has none). */
  hookRevenueLimit(hook: string): Promise<{ committedTinybar: string; limitTinybar: string; multipleBps: string; revenueSource: string } | null>;
  ensMandate(ensName: string): Promise<{ maxPrice: string; maxExposure: string }>;
  /** Tinybar that one US dollar is worth, from the network's exchange-rate system contract. */
  tinybarPerUsd(): Promise<string>;
  /** Decoded BatchSettled and BidSubmitted events, oldest first, with their consensus time. */
  batchEvents(servicer: string): Promise<Array<Record<string, string>>>;
  bidEvents(auction: string): Promise<Array<Record<string, string>>>;
  /** The trust contract's record of the chip behind the servicer's receipts, with the credential audit re-run. */
  chip(servicer: string): Promise<ChipFacts>;
}

export interface Source {
  ref: string;
  sha256: string;
}

/** How much history is fetched. These are sizes of the question, not judgements about the answer. */
/** The ledger topic also carries heartbeats and cost lines, so it is read to the end (a page is 100 messages) with a generous cap. */
export const LIMITS = { hcsPages: 200, earliestTxPerAccount: 5, latestTxPerAccount: 5, funderDepth: 2 } as const;

/** Accounts that appear in every transaction as network plumbing: fee collection and the consensus nodes. */
const NETWORK_ACCOUNTS = new Set(["0.0.3", "0.0.4", "0.0.5", "0.0.6", "0.0.7", "0.0.8", "0.0.9", "0.0.98"]);

/** How many of the newest settled batches are listed in full (the rest are in the totals; the source hash covers all of them). */
export const RECENT_BATCHES = 5;

/** How many of the newest receipts are listed in full; every receipt is still counted, summed and checked against the ledger. */
export const RECENT_RECEIPTS = 20;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const tsS = (t: string) => Number(t.split(".")[0]);

export class Recorder {
  readonly sources: Source[] = [];
  private readonly groups = new Map<string, string[]>();
  constructor(private readonly fetchText: (url: string) => Promise<{ status: number; text: string }>) {}

  /**
   * With `group`, the query is not listed on its own: it joins a digest of the group (see `closeGroups`). Used for the one
   * payment-transaction query per receipt, which would otherwise make the facts grow with every receipt.
   */
  async json<T>(url: string, group?: string): Promise<T> {
    const r = await this.fetchText(url);
    if (group) {
      const lines = this.groups.get(group) ?? [];
      lines.push(`${url} ${sha256(r.text)}`);
      this.groups.set(group, lines);
    } else {
      this.sources.push({ ref: url, sha256: sha256(r.text) });
    }
    if (Math.floor(r.status / 100) !== 2) throw new Error(`HTTP ${r.status} from ${url}`);
    return JSON.parse(r.text) as T;
  }

  /** Turns each group into one source: the number of queries, and the hash of the sorted "query answer-hash" lines. */
  closeGroups(): void {
    for (const [label, lines] of this.groups) this.sources.push({ ref: `${label}: ${lines.length} queries`, sha256: sha256([...lines].sort().join("\n")) });
    this.groups.clear();
  }

  /** A chain read has no URL; it is recorded by what was asked and the hash of the JSON it returned. */
  note<T>(ref: string, value: T): T {
    this.sources.push({ ref, sha256: sha256(JSON.stringify(value)) });
    return value;
  }
}

interface MirrorTx {
  consensus_timestamp: string;
  name: string;
  result: string;
  transaction_id: string;
  transfers?: Array<{ account: string; amount: number }>;
  token_transfers?: Array<{ token_id: string; account: string; amount: number }>;
}

export interface Receipt {
  id: string;
  at: number;
  payer: string;
  amountTinybar: string;
  paymentTx: string;
  hcsSequence: number;
}

/** `0.0.7162784@1796328933.321054453` as the mirror node's transaction id `0.0.7162784-1796328933-321054453`. */
export function mirrorTxId(t: string): string {
  const [account, stamp] = t.split("@");
  const [seconds, nanos] = (stamp ?? "").split(".");
  if (!account || !seconds || !nanos) throw new Error(`unreadable transaction id: ${t}`);
  return `${account}-${seconds}-${nanos}`;
}

/** The auction's Q96 prices converted to the unit a mandate and a bid answer use: tinybar per whole token (rounded to the nearest, since the Q96 prices are floor-truncated). */
function perToken(a: Record<string, string>) {
  const q96 = BigInt(a.q96);
  const unit = BigInt(a.tokenUnitRaw);
  const conv = (x: string) => ((BigInt(x) * unit + q96 / 2n) / q96).toString();
  return { floor: conv(a.floorPriceQ96), clearing: conv(a.clearingPriceQ96), tickSpacing: conv(a.tickSpacingQ96 ?? "0"), unit: "tinybar per whole token, the unit of a mandate's maxPrice and of maxPricePerToken in an answer" };
}

type BatchEvent = Record<string, string | undefined>;
function summariseBatches(events: BatchEvent[]) {
  const sum = (k: string) => events.reduce((n, e) => n + BigInt(e[k] ?? 0), 0n).toString();
  const times = events.map((e) => e.atS).filter((t): t is string => t !== undefined).map(Number);
  return {
    count: events.length,
    attestedTinybar: sum("attested"),
    creditedTinybar: sum("credited"),
    toReserveTinybar: sum("toReserve"),
    toOperatorTinybar: sum("toOperator"),
    firstAtS: times.length ? Math.min(...times) : null,
    lastAtS: times.length ? Math.max(...times) : null,
    recent: events.slice(-RECENT_BATCHES),
  };
}

const seenOnce = (xs: string[]) => [...new Set(xs)];

export async function gatherFacts(cfg: FactsConfig, chain: ChainReader, rec: Recorder, nowS: number): Promise<Record<string, unknown>> {
  const m = cfg.mirrorOrigin.replace(/\/$/, "");

  const [block, bond, srv, auction, mandate, ensMandate, tinybarPerUsd] = await Promise.all([
    chain.blockNumber(),
    chain.bond(cfg.bond),
    chain.servicer(cfg.servicer),
    chain.auction(cfg.auction),
    chain.mandateOnChain(cfg.agent.evmAddress),
    chain.ensMandate(cfg.agent.ensName),
    chain.tinybarPerUsd(),
  ]);
  rec.note(`chain: block number`, String(block));
  rec.note(`chain: bond ${cfg.bond}`, bond);
  rec.note(`chain: servicer ${cfg.servicer}`, srv);
  rec.note(`chain: auction ${cfg.auction}`, auction);
  rec.note(`chain: mandate mirror for ${cfg.agent.evmAddress}`, mandate);
  rec.note(`ens: ${cfg.agent.ensName} mandate records`, ensMandate);
  rec.note(`chain: exchange-rate contract, tinybar per USD`, tinybarPerUsd);

  const hook = await chain.hookOf(cfg.auction);
  const spent = await chain.hookSpent(hook, cfg.agent.evmAddress);
  const rl = rec.note(`chain: revenue limit of hook ${hook}`, await chain.hookRevenueLimit(hook));
  const revenueLimit = rl && {
    ...rl,
    roomTinybar: (BigInt(rl.limitTinybar) > BigInt(rl.committedTinybar) ? BigInt(rl.limitTinybar) - BigInt(rl.committedTinybar) : 0n).toString(),
    note: "everything committed in this auction by all bidders together may not exceed limitTinybar, which is the borrower servicer's credited (chip-signed) revenue times multipleBps / 10,000, read at each bid; a bid over the room left is rejected on chain",
  };
  rec.note(`chain: hook ${hook} exposure spent by ${cfg.agent.evmAddress}`, spent);

  const batches = rec.note(`chain: BatchSettled events of ${cfg.servicer}`, await chain.batchEvents(cfg.servicer));
  const bids = rec.note(`chain: BidSubmitted events of ${cfg.auction}`, await chain.bidEvents(cfg.auction));
  const chip = rec.note(`chain: trust contract record of the chip behind ${cfg.servicer}`, await chain.chip(cfg.servicer));

  // Borrower-related accounts, from the servicer's own getters, resolved to Hedera account ids by the mirror node.
  const relatedEvm: Array<[string, string]> = [
    ["servicer contract", cfg.servicer],
    ["issuer", String(srv.issuer)],
    ["operator", String(srv.operator)],
    ["fee vault", String(srv.vault)],
    ["coupon distributor", String(srv.distributor)],
  ];
  const related: Array<{ role: string; account: string; evmAddress: string }> = [];
  for (const [role, evm] of relatedEvm) {
    const a = await rec.json<{ account: string }>(`${m}/api/v1/accounts/${evm}`);
    related.push({ role, account: a.account, evmAddress: evm });
  }
  const relatedIds = new Set(related.map((r) => r.account));

  // Receipts the box published to its ledger topic.
  const receipts: Receipt[] = [];
  let next: string | null = `/api/v1/topics/${cfg.ledgerTopic}/messages?order=asc&limit=100`;
  for (let page = 0; page < LIMITS.hcsPages && next; page++) {
    const r: { messages: Array<{ sequence_number: number; message: string }>; links?: { next?: string | null } } = await rec.json(`${m}${next}`);
    for (const msg of r.messages) {
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(Buffer.from(msg.message, "base64").toString("utf8")) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (body.type === "revenue") {
        receipts.push({ id: String(body.receiptId), at: Number(body.at), payer: String(body.payer), amountTinybar: String(body.amountTinybar), paymentTx: String(body.paymentTx), hcsSequence: msg.sequence_number });
      }
    }
    next = r.links?.next ?? null;
  }
  const topicReadComplete = next === null;

  // Each receipt checked against the payment transaction itself on the mirror node.
  const payToAccount = related.find((r) => r.role === "servicer contract")!.account;
  const checked: Array<Receipt & { onLedger: null | { result: string; consensusS: number; payerAmountTinybar: string; servicerAmountTinybar: string } }> = [];
  for (const r of receipts) {
    const tx = await rec.json<{ transactions: MirrorTx[] }>(`${m}/api/v1/transactions/${mirrorTxId(r.paymentTx)}`, "mirror: payment transactions of the revenue receipts");
    const t = tx.transactions[0];
    const debit = t?.transfers?.find((x) => x.account === r.payer)?.amount;
    const credit = t?.transfers?.find((x) => x.account === payToAccount)?.amount;
    checked.push({ ...r, onLedger: t ? { result: t.result, consensusS: tsS(t.consensus_timestamp), payerAmountTinybar: String(debit ?? 0), servicerAmountTinybar: String(credit ?? 0) } : null });
  }

  /** The payment succeeded, the payer was debited exactly the claimed amount and the servicer account credited it. */
  const agrees = (r: (typeof checked)[number]) =>
    r.onLedger !== null && r.onLedger.result === "SUCCESS" && r.onLedger.payerAmountTinybar === `-${r.amountTinybar}` && r.onLedger.servicerAmountTinybar === r.amountTinybar;

  const totals: Record<string, { count: number; sumTinybar: bigint; firstAtS: number; lastAtS: number }> = {};
  for (const r of receipts) {
    const t = (totals[r.payer] ??= { count: 0, sumTinybar: 0n, firstAtS: r.at, lastAtS: r.at });
    t.count += 1;
    t.sumTinybar += BigInt(r.amountTinybar);
    t.firstAtS = Math.min(t.firstAtS, r.at);
    t.lastAtS = Math.max(t.lastAtS, r.at);
  }
  const payerIds = Object.keys(totals);

  // Each payer's account history, and the history of whoever funded it, to a fixed depth.
  const history = async (account: string, depth: number): Promise<Record<string, unknown>> => {
    const info = await rec.json<{ created_timestamp: string; balance?: { balance: number }; key?: { _type: string } }>(`${m}/api/v1/accounts/${account}`);
    // The mirror node answers an ascending query with no timestamp bound with an empty list (seen 2026-12-04), so the
    // search starts at the account's creation.
    const early = await rec.json<{ transactions: MirrorTx[] }>(`${m}/api/v1/transactions?account.id=${account}&order=asc&limit=${LIMITS.earliestTxPerAccount}&timestamp=gte:${info.created_timestamp}`);
    const late = await rec.json<{ transactions: MirrorTx[] }>(`${m}/api/v1/transactions?account.id=${account}&order=desc&limit=${LIMITS.latestTxPerAccount}`);
    // Accounts that sent this one HBAR in its earliest transactions: its first funders.
    const funders = seenOnce(
      early.transactions.flatMap((t) => {
        const mine = (t.transfers ?? []).find((x) => x.account === account)?.amount ?? 0;
        return mine > 0 ? (t.transfers ?? []).filter((x) => x.amount < 0 && !NETWORK_ACCOUNTS.has(x.account) && x.account !== account).map((x) => x.account) : [];
      }),
    );
    const seenTx = new Set<string>();
    const touchingRelated = [...early.transactions, ...late.transactions]
      .filter((t) => !seenTx.has(t.transaction_id) && seenTx.add(t.transaction_id))
      .flatMap((t) => (t.transfers ?? []).filter((x) => relatedIds.has(x.account) && x.amount !== 0).map((x) => ({ atS: tsS(t.consensus_timestamp), account: x.account, tinybar: String(x.amount) })));
    const out: Record<string, unknown> = {
      createdAtS: tsS(info.created_timestamp),
      keyType: info.key?._type,
      balanceTinybar: String(info.balance?.balance ?? 0),
      transfersWithBorrowerAccounts: touchingRelated,
      firstFunders: funders,
    };
    if (depth > 1) {
      out.funderHistories = {};
      for (const f of funders) {
        if (relatedIds.has(f)) continue; // a funder that IS a borrower account needs no further history
        (out.funderHistories as Record<string, unknown>)[f] = await history(f, depth - 1);
      }
    }
    return out;
  };
  // What the agent can actually commit: a bid is paid from its own account, and gas is paid from the same balance.
  const own = await rec.json<{ balance?: { balance: number } }>(`${m}/api/v1/accounts/${cfg.agent.hederaAccount}`);
  const payers: Record<string, unknown> = {};
  for (const p of payerIds) payers[p] = await history(p, LIMITS.funderDepth);

  rec.closeGroups();
  return {
    schema: "lender-facts-v3",
    gatheredAtS: nowS,
    agent: { ...cfg.agent, hbarBalanceTinybar: String(own.balance?.balance ?? 0), balanceNote: "a bid is paid from this balance, and so is its gas" },
    mandate: {
      onChainMirror: mandate,
      exposureAlreadySpentTinybar: spent,
      ensRecords: { name: cfg.agent.ensName, ...ensMandate },
      note: "prices are tinybar per whole token; the on-chain mirror is what the auction's hook enforces; ENS records reach it by CCIP with a delay",
    },
    bond: { address: cfg.bond, ...bond },
    auction: { address: cfg.auction, hook, currentBlock: String(block), ...auction, pricesPerTokenTinybar: perToken(auction), revenueLimit, bidsSoFar: bids },
    exchangeRate: { tinybarPerUsd },
    borrower: { servicer: { address: cfg.servicer, ...srv }, relatedAccounts: related, settledBatches: summariseBatches(batches), chip },
    revenue: {
      receiptCount: checked.length,
      topicReadComplete,
      // The size of the facts must not depend on how many receipts there are: the newest are listed in full, the rest are in the
      // totals and the ledger check, and a receipt that does not agree with its payment transaction is always listed.
      recentReceipts: checked.slice(-RECENT_RECEIPTS),
      ledgerCheck: { checked: checked.length, agreeing: checked.filter(agrees).length, notAgreeing: checked.filter((r) => !agrees(r)) },
      totalsByPayer: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, { ...v, sumTinybar: v.sumTinybar.toString() }])),
    },
    payers,
    sources: rec.sources,
  };
}

export const payersOf = (facts: Record<string, unknown>): string[] => Object.keys((facts.revenue as { totalsByPayer: Record<string, unknown> }).totalsByPayer);
export const factsHash = (facts: unknown) => sha256(JSON.stringify(facts));
