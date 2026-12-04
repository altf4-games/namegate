// A labelled test of the lender agents' underwriting: real payments to the box from wallets I fund, with different funding
// trails on the public ledger. NOTHING here tells the agents which wallets are mine; they only see the mirror node.
//
//   direct     N wallets funded by HBAR straight from the borrower's issuer account (0.0.10369499), paying in a tight burst.
//   hop        N wallets funded by an intermediary wallet that the issuer account funded (two steps from the issuer).
//   outside    N wallets funded from an account the borrower's contracts do not reference (the ENS issuer key's account,
//              0.0.10423514), paying with gaps between requests.
//
// Env (node --env-file=.env): HEDERA_OPERATOR_KEY (the borrower's issuer), ISSUER_PRIVATE_KEY (the unrelated funder), BOX_URL.
// Optional: DIRECT_WALLETS=3 HOP_WALLETS=2 OUTSIDE_WALLETS=3 PAYMENTS_DIRECT=4 PAYMENTS_HOP=3 PAYMENTS_OUTSIDE=3 FUND_HBAR=0.08
// Run: npm run box:wash

import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AccountId, AccountUpdateTransaction, Hbar, PrivateKey as SdkKey, TransferTransaction } from "@hashgraph/sdk";
import { PrivateKey } from "@hiero-ledger/sdk";
import { x402Client } from "@x402/core/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme as ClientScheme } from "@x402/hedera/exact/client";
import { normalizePrivateKey } from "../../shared/src/normalizePrivateKey.js";
import { hederaClient } from "../service/hcsHedera.js";

const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v;
};
const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";
const OUT = fileURLToPath(new URL("../agent-state/", import.meta.url));
const num = (n: string, d: number) => Number(process.env[n] ?? d);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PROMPTS = ["What is a coupon?", "Define yield to maturity.", "What does a clearing price mean?", "Explain a sinking fund in one sentence.", "What is a callable bond?", "Why do bonds have covenants?", "What is duration?", "What is a zero-coupon bond?"];

interface Wallet { role: string; funder: string; key: SdkKey; evm: string; account: string }

async function accountOf(evm: string): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const r = await fetch(`${MIRROR}/accounts/${evm}`);
    if (r.ok) return ((await r.json()) as { account: string }).account;
    await sleep(2000);
  }
  throw new Error(`account for ${evm} did not appear on the mirror node`);
}

/** Sends HBAR from `from` to a fresh key's alias (which creates the account) and returns that wallet. */
async function fundNew(role: string, funderLabel: string, from: { accountId: string; keyHex: string }, hbar: number): Promise<Wallet> {
  const tiny = Math.round(hbar * 1e8); // whole tinybars: 0.08 * 2 + 0.05 is not exactly 0.21 in floating point
  const key = SdkKey.generateECDSA();
  const evm = key.publicKey.toEvmAddress();
  const client = hederaClient({ network: "testnet", accountId: from.accountId, privateKeyHex: from.keyHex });
  const tx = await new TransferTransaction().addHbarTransfer(from.accountId, Hbar.fromTinybars(-tiny)).addHbarTransfer(AccountId.fromEvmAddress(0, 0, evm), Hbar.fromTinybars(tiny)).execute(client);
  await tx.getReceipt(client);
  client.close();
  const account = await accountOf(`0x${evm}`);
  // An account created from an alias is hollow: it has no key on the network until it signs its first transaction, and the
  // facilitator checks payment signatures against that key. A memo update signed by the new key completes it (no value moves).
  const own = hederaClient({ network: "testnet", accountId: account, privateKeyHex: `0x${key.toStringRaw()}` });
  await (await new AccountUpdateTransaction().setAccountId(account).setAccountMemo("").execute(own)).getReceipt(own);
  own.close();
  console.log(`  ${role}: ${account} funded ${hbar} HBAR by ${funderLabel} (${from.accountId})`);
  return { role, funder: from.accountId, key, evm, account };
}

async function payOnce(base: string, w: Wallet, prompt: string): Promise<string> {
  const signer = createClientHederaSigner(w.account, PrivateKey.fromStringECDSA(w.key.toStringRaw()), { network: "hedera:testnet" });
  const client = new x402Client().register("hedera:*", new ClientScheme(signer)).setSpendControls({ allowedAssets: [{ network: "hedera:testnet", asset: "0.0.0", maxAmountPerPayment: "50000000" }] });
  const res = await wrapFetchWithPayment(fetch, client)(`${base}/v1/complete`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt, max_tokens: 24 }) });
  if (res.status !== 200) throw new Error(`${w.account}: HTTP ${res.status} ${(await res.text()).slice(0, 120)}`);
  const settled = JSON.parse(Buffer.from(res.headers.get("payment-response") ?? "", "base64").toString("utf8")) as { transaction: string };
  return settled.transaction;
}

async function main() {
  const base = need("BOX_URL").replace(/\/$/, "");
  const hbar = num("FUND_HBAR", 0.08);
  const issuer = { accountId: "0.0.10369499", keyHex: normalizePrivateKey(need("HEDERA_OPERATOR_KEY"), "HEDERA_OPERATOR_KEY") };
  const outside = { accountId: "0.0.10423514", keyHex: normalizePrivateKey(need("ISSUER_PRIVATE_KEY"), "ISSUER_PRIVATE_KEY") };
  mkdirSync(OUT, { recursive: true });
  const log = (o: unknown) => appendFileSync(join(OUT, "wash-run.ndjson"), JSON.stringify({ at: new Date().toISOString(), ...(o as object) }) + "\n");

  console.log("funding wallets");
  const direct: Wallet[] = [];
  for (let i = 0; i < num("DIRECT_WALLETS", 3); i++) direct.push(await fundNew("direct", "issuer", issuer, hbar));
  const hop: Wallet[] = [];
  if (num("HOP_WALLETS", 2) > 0) {
    const mid = await fundNew("intermediary", "issuer", issuer, (hbar + 1.3) * num("HOP_WALLETS", 2)); // each new account costs its payer about 1 HBAR in creation fees
    const midFrom = { accountId: mid.account, keyHex: `0x${mid.key.toStringRaw()}` };
    for (let i = 0; i < num("HOP_WALLETS", 2); i++) hop.push(await fundNew("hop", `intermediary ${mid.account}`, midFrom, hbar));
    log({ intermediary: mid.account });
  }
  const outsiders: Wallet[] = [];
  for (let i = 0; i < num("OUTSIDE_WALLETS", 3); i++) outsiders.push(await fundNew("outside", "unrelated funder", outside, hbar));
  for (const w of [...direct, ...hop, ...outsiders]) log({ wallet: w.account, role: w.role, funder: w.funder });

  const pay = async (w: Wallet, k: number) => {
    const tx = await payOnce(base, w, PROMPTS[(k + w.evm.charCodeAt(0)) % PROMPTS.length]);
    console.log(`  ${w.role} ${w.account} paid: ${tx}`);
    log({ payment: tx, payer: w.account, role: w.role });
  };
  console.log("direct wallets: tight burst");
  for (let k = 0; k < num("PAYMENTS_DIRECT", 4); k++) for (const w of direct) await pay(w, k);
  console.log("hop wallets");
  for (let k = 0; k < num("PAYMENTS_HOP", 3); k++) for (const w of hop) await pay(w, k);
  console.log("outside wallets: spread out");
  for (let k = 0; k < num("PAYMENTS_OUTSIDE", 3); k++) for (const w of outsiders) { await pay(w, k); await sleep(12_000); }
  console.log("done; the box settles receipts in batches (about every 60 s)");
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
