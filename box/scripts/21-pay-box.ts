// Buys one completion from the box over x402 on Hedera and prints what came back.
// Env: BOX_URL, PAYER_ACCOUNT_ID, PAYER_KEY_ENV (name of the env var with the payer's ECDSA key, default BOX_CHALLENGER_KEY).
// Run: npm run box:pay -- "your prompt"

import { PrivateKey } from "@hiero-ledger/sdk";
import { x402Client } from "@x402/core/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme as ClientScheme } from "@x402/hedera/exact/client";
import { normalizePrivateKey } from "../../shared/src/normalizePrivateKey.js";

const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v;
};

async function main() {
  const base = need("BOX_URL").replace(/\/$/, "");
  const keyEnv = process.env.PAYER_KEY_ENV ?? "BOX_CHALLENGER_KEY";
  const key = PrivateKey.fromStringECDSA(normalizePrivateKey(need(keyEnv), keyEnv).replace(/^0x/, ""));
  const signer = createClientHederaSigner(need("PAYER_ACCOUNT_ID"), key, { network: "hedera:testnet" });
  const client = new x402Client()
    .register("hedera:*", new ClientScheme(signer))
    .setSpendControls({ allowedAssets: [{ network: "hedera:testnet", asset: "0.0.0", maxAmountPerPayment: "50000000" }] });
  const pay = wrapFetchWithPayment(fetch, client);

  const prompt = process.argv[2] ?? "In one sentence: what is a bond coupon?";
  const res = await pay(`${base}/v1/complete`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt, max_tokens: 48 }) });
  console.log("status:", res.status);
  console.log("body:", await res.text());
  const settled = res.headers.get("payment-response");
  if (settled) console.log("payment-response:", Buffer.from(settled, "base64").toString("utf8"));
  if (res.status !== 200) process.exitCode = 3;
}

main().catch((e) => { console.error(e); process.exit(1); });
