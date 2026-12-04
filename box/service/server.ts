// The box's HTTP service: paid completions from a local model, receipts into a ledger on disk.
// Env: PAY_TO (servicer account id), LEDGER_DIR, LLM_URL (default http://127.0.0.1:8081), PORT (default 8402),
// PRICE_TINYBAR (default 1000000), PUBLIC_URL (shown in /info), BOND_SERVICER_ADDRESS, TPM_TRUST_ADDRESS.
// Settling receipts on chain also needs EK_HASH, BOX_TREASURY_KEY (pays the gas), TPM_SCRIPTS_DIR and TPM_KEY_DIR;
// without BOX_TREASURY_KEY the service still sells and records receipts but settles nothing.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.js";
import { llamaClient } from "./llm.js";
import { Ledger } from "./receipts.js";
import { settleNext } from "./batch.js";
import { SettlementMonitor, lowBalance } from "./settlementMonitor.js";
import { realBatchChain } from "./chainDeps.js";
import { localTpmSigner } from "./tpmLocal.js";
import { HcsPublisher, ledgerEvents } from "./hcs.js";
import { accountIdForEvmAddress, createLedgerTopic, hederaClient, hederaSink } from "./hcsHedera.js";
import { privateKeyToAccount } from "viem/accounts";
import { createPricer } from "./pricing.js";
import { CostLedger } from "./costs.js";
import { hederaRateSource } from "./rateHedera.js";
import express from "express";
import { retry } from "./retry.js";
import { discounted, rescueDiscount, sampledState } from "./solvency.js";
import { createPublicClient, http } from "viem";
import { servicerAbi } from "../src/servicer.js";

const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v;
};

const dir = need("LEDGER_DIR");
mkdirSync(dir, { recursive: true });
const ledger = new Ledger(join(dir, "receipts.ndjson"), join(dir, "batches.ndjson"));
const costs = new CostLedger(join(dir, "costs.ndjson"));
const port = Number(process.env.PORT ?? "8402");
const info: Record<string, unknown> = {
  servicer: process.env.BOND_SERVICER_ADDRESS,
  trust: process.env.TPM_TRUST_ADDRESS,
  publicUrl: process.env.PUBLIC_URL,
};
// Priced in US cents and converted with the exchange-rate system contract; PRICE_TINYBAR is only the fallback.
const fallbackTinybar = BigInt(process.env.PRICE_TINYBAR ?? "1000000");
const pricer = createPricer({
  tinycents: BigInt(process.env.PRICE_TINYCENTS ?? "5000000"), // 0.05 US cent per request
  source: hederaRateSource(process.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api"),
  fallbackTinybar,
  log: (l) => console.log(l),
});
// "Keep it solvent": when the servicer's reserve is short of the next coupon the price falls (solvency.ts). Without a servicer
// address, or if the chain cannot be read, the plain price is quoted.
const servicerAddress = process.env.BOND_SERVICER_ADDRESS as `0x${string}` | undefined;
const chainReader = createPublicClient({ transport: http(process.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api") });
const servicerState = sampledState(
  async () => {
    const read = <T>(functionName: string) => chainReader.readContract({ address: servicerAddress!, abi: servicerAbi, functionName } as never) as Promise<T>;
    const [running, reserve, target, nextCouponAt, period] = await Promise.all([read<boolean>("running"), read<bigint>("reserve"), read<bigint>("target"), read<bigint>("nextCouponAt"), read<bigint>("period")]);
    return { running, reserve, target, nextCouponAt, period };
  },
  { log: (l) => console.log(l) },
);
const quote = async () => {
  const q = await pricer.quote();
  const st = servicerAddress ? await servicerState() : undefined;
  if (!st) return q;
  const r = rescueDiscount(st);
  return {
    tinybar: discounted(q.tinybar, r.discountBps),
    basis: q.basis,
    rescue: { discountBps: r.discountBps.toString(), fullPriceTinybar: q.tinybar.toString(), shortfallTinybar: r.shortfall.toString(), secondsToCoupon: r.secondsLeft.toString(), reserveTinybar: st.reserve.toString(), targetTinybar: st.target.toString(), why: r.why, sampledAtS: st.nowS.toString() },
  };
};
const settlementMonitor = new SettlementMonitor();
const app = createApp({
  ledger,
  llm: llamaClient(process.env.LLM_URL ?? "http://127.0.0.1:8081"),
  payTo: need("PAY_TO"),
  priceTinybar: quote,
  info,
  rootRedirect: process.env.DASHBOARD_DIR ? "/dashboard/" : undefined,
  settlement: () => settlementMonitor.snapshot(),
});
// The public dashboard (static files; it reads the ledgers itself in the browser). DASHBOARD_DIR is where they were copied to.
if (process.env.DASHBOARD_DIR) app.use("/dashboard", express.static(process.env.DASHBOARD_DIR, { index: "index.html", maxAge: 0 }));
// Loopback only: the tunnel is the one way in.
app.listen(port, "127.0.0.1", () => console.log(`box service on 127.0.0.1:${port}, ${ledger.pending().length} receipts pending`));

if (process.env.BOX_TREASURY_KEY) {
  const chain = realBatchChain({
    rpcUrl: process.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api",
    trust: need("TPM_TRUST_ADDRESS") as `0x${string}`,
    servicer: need("BOND_SERVICER_ADDRESS") as `0x${string}`,
    ekHash: need("EK_HASH") as `0x${string}`,
    privateKey: process.env.BOX_TREASURY_KEY as `0x${string}`,
  });
  const sign = localTpmSigner({ scriptsDir: need("TPM_SCRIPTS_DIR"), keyDir: need("TPM_KEY_DIR") });
  const everyMs = Number(process.env.BATCH_INTERVAL_S ?? "120") * 1000;
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      settlementMonitor.record(await settleNext({ ledger, chain, sign, log: (l) => console.log(l) }), Math.floor(Date.now() / 1000));
    } catch (e) {
      console.log(`batch job error: ${(e as Error).message}`);
    } finally {
      running = false;
    }
  }, everyMs);
  // The account that submits settleBatch pays its gas: a gas hold of about 1.6 HBAR for a 900,000-gas call. Below the
  // threshold the next batch will fail, so say so before it does (default 3 HBAR, two holds).
  const lowTinybar = BigInt(process.env.LOW_BALANCE_TINYBAR ?? "300000000");
  const watchBalance = async () => {
    try {
      const wei = await chain.submitterBalanceWei!();
      settlementMonitor.setBalanceWei(wei);
      const tinybar = BigInt(settlementMonitor.snapshot().submitterBalanceTinybar!);
      if (lowBalance(tinybar, lowTinybar)) console.log(`WARNING: the account that submits settleBatch holds ${tinybar} tinybar, below ${lowTinybar}; batches will fail when it cannot cover the gas hold`);
    } catch (e) {
      console.log(`could not read the submitting account's balance: ${(e as Error).message}`);
    }
  };
  void watchBalance();
  setInterval(() => void watchBalance(), 60_000);
  console.log(`settling receipts every ${everyMs / 1000}s`);
}

// The revenue ledger on Hedera Consensus Service: every paid request and every settled batch, published in order, plus a
// heartbeat that a dashboard reads as "offline since". Needs the treasury key (the topic's only submitter).
if (process.env.BOX_TREASURY_KEY) {
  void (async () => {
    try {
      await retry(async () => {
        const key = process.env.BOX_TREASURY_KEY as string;
        const mirror = process.env.MIRROR_NODE_ORIGIN ?? "https://testnet.mirrornode.hedera.com";
        const accountId = process.env.BOX_TREASURY_ACCOUNT ?? (await accountIdForEvmAddress(mirror, privateKeyToAccount(key as `0x${string}`).address));
        const client = hederaClient({ network: "testnet", accountId, privateKeyHex: key });
        const topicFile = join(dir, "hcs-topic.txt");
        let topic = process.env.BOX_HCS_TOPIC ?? (existsSync(topicFile) ? readFileSync(topicFile, "utf8").trim() : "");
        if (!topic) {
          topic = await createLedgerTopic(client, key, "Box Bond revenue ledger: paid requests, settled batches, heartbeats");
          writeFileSync(topicFile, topic + "\n");
          console.log(`created HCS topic ${topic}`);
        }
        info.hcsTopic = topic;
        const publisher = new HcsPublisher(hederaSink(client, topic), join(dir, "hcs-posted.ndjson"), (l) => console.log(l));
        let busy = false;
        const publish = async () => {
          if (busy) return;
          busy = true;
          try {
            await publisher.publishPending(ledgerEvents(ledger, process.env.BOND_SERVICER_ADDRESS, costs.all()));
          } finally {
            busy = false;
          }
        };
        setInterval(() => void publish(), 20_000);
        setInterval(() => {
          const batches = ledger.batches();
          publisher.heartbeat({ pendingReceipts: ledger.pending().length, lastBatchNonce: batches.length ? batches[batches.length - 1].nonce : null, settlement: settlementMonitor.snapshot() }).catch((e) => console.log(`heartbeat failed: ${(e as Error).message}`));
        }, 300_000);
        console.log(`publishing the ledger to HCS topic ${topic} as ${accountId}`);
      }, { attempts: 120, delayMs: 10_000, onFail: (e, n) => console.log(`HCS start-up try ${n} failed (the network may not be up yet): ${e.message}`) });
    } catch (e) {
      console.log(`HCS publishing is off: ${(e as Error).message}`);
    }
  })();
}
