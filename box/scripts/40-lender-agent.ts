// One decision cycle of a lender agent against the live bond auction: gather facts, publish them to the agent's own HCS
// topic, ask a model (paid for over x402 from the agent's own account), publish the decision, then bid, then publish the
// outcome. Runs on any machine; it needs no access to the box.
//
//   npm run box:lender -- a            lendera.   npm run box:lender -- b       lenderb.
//   npm run box:lender -- a --facts    only gather and print the facts (no model, no HCS message, no bid).
//   npm run box:lender -- a --unaware      the mandate is hidden from the model (a labelled test of the hook); the log says lender-v4-unaware.
//   npm run box:lender -- a --model-only   one paid model call on the current facts, printed; nothing published, no bid.
//
// Env (node --env-file=.env): LENDER_A_PRIVATE_KEY / LENDER_B_PRIVATE_KEY, HEDERA_RPC_URL, SEPOLIA_RPC_URL,
// MANDATE_MIRROR_ADDRESS, ISSUER_RESOLVER_ADDRESS, BOND_ADDRESS. Optional: AUCTION_ADDRESS (default: the auction in box/auction-state.json),
// BOND_SERVICER_ADDRESS, LEDGER_TOPIC, MODEL, MODEL_ENDPOINT.

import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PrivateKey } from "@hiero-ledger/sdk";
import { x402Client } from "@x402/core/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme as ClientScheme } from "@x402/hedera/exact/client";
import { publicClient as sepoliaClient } from "../../ens/src/client.js";
import { publicClient as hederaPublic } from "../../hedera/src/client.js";
import { normalizePrivateKey } from "../../shared/src/normalizePrivateKey.js";
import { CostLedger } from "../service/costs.js";
import { buyInput } from "../service/inputs.js";
import { createLedgerTopic, hederaClient } from "../service/hcsHedera.js";
import { agentSink } from "../agent/sink.js";
import { DecisionLog, encodeFacts, MAX_RECORD_BYTES } from "../agent/decisionLog.js";
import { gatherFacts, payersOf, Recorder, type FactsConfig } from "../agent/facts.js";
import { buildPrompt, parseDecision } from "../agent/decision.js";
import { realChainReader } from "../agent/chainReader.js";
import { runLender } from "../agent/lender.js";
import { auctionAbi, decodeAuctionRevert } from "../src/auction.js";
import { mirrorRevertData, walletFromEnv } from "../src/chain.js";
import { withGasPriceRetry } from "../src/gasRetry.js";
// @ts-expect-error plain JS module shared with the dashboard
import { readFund, fundWarnings } from "../dashboard/fundsModel.js";
// @ts-expect-error plain JS module shared with the dashboard
import { probeBid } from "../dashboard/probe.js";

const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v;
};
const MIRROR = "https://testnet.mirrornode.hedera.com";
const USDC = "0.0.429274";
// nemotron-3-super-120b is a reasoning model and spends the seller's whole 4,096-token completion cap on reasoning when given the
// facts (finish "length", empty answer, measured 2026-12-04 with 4 prompt sizes), so the non-reasoning model is the default.
const DEFAULT_MODEL = "nvidia/nemotron-3.5-bolt";
// LENDER_STATE_DIR lets the agent run from a bundle on another machine (a bundle has no file URL of its own); the topic file
// in it must be the agent's existing one, or a new topic is created.
const STATE_DIR = process.env.LENDER_STATE_DIR ?? fileURLToPath(new URL("../agent-state/", import.meta.url));

async function main() {
  const which = process.argv[2];
  if (which !== "a" && which !== "b") throw new Error("usage: box:lender -- a|b [--facts]");
  const factsOnly = process.argv.includes("--facts");
  const name = which === "a" ? "lendera" : "lenderb";
  const keyEnv = which === "a" ? "LENDER_A_PRIVATE_KEY" : "LENDER_B_PRIVATE_KEY";
  const wallet = walletFromEnv(keyEnv);
  const keyHex = normalizePrivateKey(need(keyEnv), keyEnv);
  const evm = wallet.account.address;
  const acct = (await (await fetch(`${MIRROR}/api/v1/accounts/${evm}`)).json()) as { account: string };

  const auctionAddress = process.env.AUCTION_ADDRESS ?? (JSON.parse(readFileSync(fileURLToPath(new URL("../auction-state.json", import.meta.url)), "utf8")) as { auction?: string }).auction;
  if (!auctionAddress) throw new Error("no auction in box/auction-state.json: run the auction's open stage first (or set AUCTION_ADDRESS)");
  const cfg: FactsConfig = {
    agent: { name, evmAddress: evm, hederaAccount: acct.account, ensName: `${name}.namegate.eth` },
    servicer: process.env.BOND_SERVICER_ADDRESS ?? "0x1349632fef7db1070061e5d76c3d2bcff52ecef6",
    bond: need("BOND_ADDRESS"),
    auction: auctionAddress,
    ledgerTopic: process.env.LEDGER_TOPIC ?? "0.0.11724077",
    mirrorOrigin: MIRROR,
  };
  const chain = realChainReader({
    hedera: hederaPublic as never, sepolia: sepoliaClient as never, hederaRpcUrl: need("HEDERA_RPC_URL"), mirrorOrigin: MIRROR,
    mandateMirror: need("MANDATE_MIRROR_ADDRESS") as `0x${string}`, ensResolver: need("ISSUER_RESOLVER_ADDRESS") as `0x${string}`,
  });
  const gather = async () => gatherFacts(cfg, chain, new Recorder(async (url) => { const r = await fetch(url); return { status: r.status, text: await r.text() }; }), Math.floor(Date.now() / 1000));

  const modelOnly = process.argv.includes("--model-only");
  // A labelled test: the model is not told about its mandate, to show the auction's hook enforces it regardless.
  const variant = process.argv.includes("--unaware") ? ("unaware" as const) : ("standard" as const);
  if (factsOnly) {
    const f = await gather();
    const json = JSON.stringify(f);
    console.log(`facts for ${name}: ${Buffer.byteLength(json)} bytes, ${(f.sources as unknown[]).length} sources, payers: ${Object.keys((f.revenue as { totalsByPayer: object }).totalsByPayer).join(", ") || "none"}`);
    const enc = encodeFacts(json);
    console.log(`as published: ${enc.encoding}, ${Buffer.byteLength(enc.payload)} bytes (a record may hold ${MAX_RECORD_BYTES})`);
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(join(STATE_DIR, `${name}-facts-latest.json`), JSON.stringify(f, null, 1));
    console.log(`full facts written to box/agent-state/${name}-facts-latest.json`);
    return;
  }

  mkdirSync(STATE_DIR, { recursive: true });
  if (modelOnly) {
    // One paid model call on the current facts; nothing is published and no bid is made.
    const facts = await gather();
    const key0 = PrivateKey.fromStringECDSA(keyHex.replace(/^0x/, ""));
    const x0 = new x402Client().register("hedera:*", new ClientScheme(createClientHederaSigner(acct.account, key0, { network: "hedera:testnet" }))).setSpendControls({ allowedAssets: [{ network: "hedera:testnet", asset: USDC, maxAmountPerPayment: "5000" }] });
    const r = await buyInput({ pay: wrapFetchWithPayment(fetch, x0), costs: new CostLedger(join(STATE_DIR, `${name}-costs.ndjson`)), endpoint: process.env.MODEL_ENDPOINT ?? "https://api.rhizo.reza.dev/v1/chat/completions", model: process.env.MODEL ?? DEFAULT_MODEL, prompt: buildPrompt(facts, undefined, variant), purpose: `${name} model-only probe`, maxTokens: Number(process.env.MAX_TOKENS ?? "4000"), allowed: { network: "hedera:testnet", asset: USDC, maxPerPayment: 5000n, budget: 200_000n } });
    console.log(`payment ${r.cost.paymentTx}\nfinish ${r.meta.finishReason}, usage ${JSON.stringify(r.meta.usage)}\nraw answer (${r.output.length} chars):\n${r.output}`);
    try {
      const d = parseDecision(r.output, payersOf(facts));
      console.log("\nPARSED OK:", JSON.stringify(d, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 1));
    } catch (e) {
      console.log("\nPARSE FAILED:", (e as Error).message);
    }
    return;
  }
  const client = hederaClient({ network: "testnet", accountId: acct.account, privateKeyHex: keyHex });
  const topicFile = join(STATE_DIR, `${name}-topic.txt`);
  let topic = existsSync(topicFile) ? readFileSync(topicFile, "utf8").trim() : "";
  if (!topic) {
    topic = await createLedgerTopic(client, keyHex, `Box Bond lender agent ${name}: facts, decisions and outcomes`);
    writeFileSync(topicFile, topic + "\n");
    console.log(`created decision topic ${topic} for ${name}`);
  }
  console.log(`${name} (${acct.account}) logs to HCS topic ${topic}`);
  // Same floors the dashboard shows: a lender under them can still decide, but its bid or its model call may fail.
  const fund = await readFund(fetch, MIRROR, { name, account: acct.account, role: "lender" });
  for (const w of fundWarnings([fund])) console.log(`WARNING: ${w}`);

  const key = PrivateKey.fromStringECDSA(keyHex.replace(/^0x/, ""));
  const signer = createClientHederaSigner(acct.account, key, { network: "hedera:testnet" });
  const model = process.env.MODEL ?? DEFAULT_MODEL;
  const maxPer = 5000n;
  const x = new x402Client().register("hedera:*", new ClientScheme(signer)).setSpendControls({ allowedAssets: [{ network: "hedera:testnet", asset: USDC, maxAmountPerPayment: maxPer.toString() }] });
  const pay = wrapFetchWithPayment(fetch, x);
  const costs = new CostLedger(join(STATE_DIR, `${name}-costs.ndjson`));

  const run = await runLender({
    agent: name,
    variant,
    gather,
    log: new DecisionLog(agentSink(client, topic)),
    now: () => Math.floor(Date.now() / 1000),
    ask: async (prompt) => {
      const r = await buyInput({ pay, costs, endpoint: process.env.MODEL_ENDPOINT ?? "https://api.rhizo.reza.dev/v1/chat/completions", model, prompt, purpose: `${name} lending decision`, maxTokens: Number(process.env.MAX_TOKENS ?? "4000"), allowed: { network: "hedera:testnet", asset: USDC, maxPerPayment: maxPer, budget: 200_000n } });
      return { output: r.output, model, paymentTx: r.cost.paymentTx };
    },
    simulate: async ({ maxPriceQ96, amountTinybar }) => {
      const p = await probeBid(fetch, MIRROR, { auction: cfg.auction, from: evm, priceQ96: maxPriceQ96, amountTinybar });
      if (p.accepted) return { accepted: true };
      const why = `${p.reason.name}(${(p.reason.args as unknown[]).map(String).join(", ")})${p.reason.viaHook ? " from the hook" : ""}`;
      console.log(`simulation refused the bid: ${why}`);
      return { accepted: false, reason: why };
    },
    bid: async ({ maxPriceQ96, amountTinybar }) => {
      const hash = await withGasPriceRetry(() =>
        wallet.client.writeContract({
          address: cfg.auction as `0x${string}`, abi: auctionAbi, functionName: "submitBid",
          args: [maxPriceQ96, amountTinybar, evm, "0x"], value: amountTinybar * 10_000_000_000n, account: wallet.account, chain: undefined, gas: 900_000n,
        }),
      );
      const r = await hederaPublic.waitForTransactionReceipt({ hash });
      if (r.status === "success") return { hash, status: "success" as const, gasUsed: r.gasUsed.toString() };
      const data = await mirrorRevertData(hash);
      return { hash, status: "reverted" as const, revert: data ? decodeAuctionRevert(data) : "revert data not available", gasUsed: r.gasUsed.toString() };
    },
  });
  appendFileSync(join(STATE_DIR, `${name}-runs.ndjson`), JSON.stringify({ at: new Date().toISOString(), topic, ...run, plan: run.plan ? JSON.parse(JSON.stringify(run.plan, (_k, v) => (typeof v === "bigint" ? v.toString() : v))) : null, decision: run.decision ? JSON.parse(JSON.stringify(run.decision, (_k, v) => (typeof v === "bigint" ? v.toString() : v))) : null }) + "\n");
  console.log(`decision: ${run.decision?.action ?? "none"}`);
  console.log(`reasoning: ${run.decision?.reasoning ?? "(no valid decision)"}`);
  console.log(`HCS: facts #${run.factsSequence}, decision #${run.decisionSequence}, outcome #${run.outcomeSequence} on ${topic}`);
  console.log(run.bid ? `bid ${run.bid.status}: ${run.bid.hash}${run.bid.revert ? ` (${run.bid.revert})` : ""}` : `no bid${run.plan?.kind === "none" ? `: ${run.plan.why}` : ""}`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
