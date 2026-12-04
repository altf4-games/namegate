// The box treasury buys one input over x402 on Hedera and records the cost for the HCS ledger.
// Runs on the box, where the treasury key lives. Env: BOX_TREASURY_KEY (0x ECDSA hex), LEDGER_DIR,
// optional BOX_TREASURY_ACCOUNT, MIRROR_NODE (default testnet mirror), INPUT_ENDPOINT, INPUT_MODEL, INPUT_PROMPT,
// INPUT_BUDGET (smallest USDC units, default 20000 = $0.02), INPUT_MAX_PER_PAYMENT (default 5000).
// Without USDC the script stops after printing the account to fund; it never spends anything it was not pointed at.

import { join } from "node:path";
import { AccountId, TokenAssociateTransaction, TokenId } from "@hashgraph/sdk";
import { PrivateKey } from "@hiero-ledger/sdk";
import { x402Client } from "@x402/core/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme as ClientScheme } from "@x402/hedera/exact/client";
import { privateKeyToAccount } from "viem/accounts";
import { CostLedger } from "../service/costs.js";
import { accountIdForEvmAddress, hederaClient } from "../service/hcsHedera.js";
import { buyInput } from "../service/inputs.js";

const USDC = "0.0.429274"; // testnet USDC the Circle faucet sends
const NETWORK = "hedera:testnet";
const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v;
};

async function usdcBalance(mirror: string, account: string): Promise<{ associated: boolean; balance: bigint }> {
  const r = await fetch(`${mirror}/api/v1/accounts/${account}/tokens?token.id=${USDC}`);
  if (!r.ok) throw new Error(`mirror node ${r.status}`);
  const j = (await r.json()) as { tokens: Array<{ balance: number }> };
  return j.tokens.length === 0 ? { associated: false, balance: 0n } : { associated: true, balance: BigInt(j.tokens[0].balance) };
}

async function main() {
  const mirror = (process.env.MIRROR_NODE ?? "https://testnet.mirrornode.hedera.com").replace(/\/$/, "");
  const keyHex = need("BOX_TREASURY_KEY");
  const account = process.env.BOX_TREASURY_ACCOUNT ?? (await accountIdForEvmAddress(mirror, privateKeyToAccount(keyHex as `0x${string}`).address));
  console.log("treasury account:", account);

  let st = await usdcBalance(mirror, account);
  if (!st.associated) {
    const client = hederaClient({ network: "testnet", accountId: account, privateKeyHex: keyHex });
    const tx = await new TokenAssociateTransaction().setAccountId(AccountId.fromString(account)).setTokenIds([TokenId.fromString(USDC)]).execute(client);
    const rc = await tx.getReceipt(client);
    console.log("associated USDC:", rc.status.toString(), tx.transactionId.toString());
    st = await usdcBalance(mirror, account);
  }
  console.log(`USDC balance: ${st.balance} (6 decimals)`);

  const budget = BigInt(process.env.INPUT_BUDGET ?? "20000");
  const maxPer = BigInt(process.env.INPUT_MAX_PER_PAYMENT ?? "5000");
  if (st.balance < maxPer) {
    console.log(`Not enough USDC to pay up to ${maxPer}. Fund ${account} (EVM ${privateKeyToAccount(keyHex as `0x${string}`).address}) from the Circle faucet (USDC, Hedera Testnet), then run again.`);
    process.exitCode = 2;
    return;
  }

  const key = PrivateKey.fromStringECDSA(keyHex.replace(/^0x/, ""));
  const signer = createClientHederaSigner(account, key, { network: NETWORK });
  const client = new x402Client()
    .register("hedera:*", new ClientScheme(signer))
    .setSpendControls({ allowedAssets: [{ network: NETWORK, asset: USDC, maxAmountPerPayment: maxPer.toString() }] });
  const pay = wrapFetchWithPayment(fetch, client);

  const r = await buyInput({
    pay,
    costs: new CostLedger(join(need("LEDGER_DIR"), "costs.ndjson")),
    endpoint: process.env.INPUT_ENDPOINT ?? "https://api.rhizo.reza.dev/v1/chat/completions",
    model: process.env.INPUT_MODEL ?? "nvidia/nemotron-3.5-bolt",
    prompt: process.env.INPUT_PROMPT ?? "In one sentence: what makes a bond coupon different from a loan repayment?",
    purpose: "input for the box's own answers",
    allowed: { network: NETWORK, asset: USDC, maxPerPayment: maxPer, budget },
  });
  console.log("answer:", r.output);
  console.log("cost:", JSON.stringify(r.cost));
}

// The Hedera client keeps sockets open, so exit explicitly once the work is done.
main().then(() => process.exit(process.exitCode ?? 0), (e) => { console.error(e); process.exit(1); });
