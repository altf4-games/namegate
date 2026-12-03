// Probe: does the Blocky402 facilitator settle an HBAR `exact` payment whose payTo is a contract account (the
// servicer)? An in-process resource server charges 0.01 HBAR; a client pays from another account.
// Env: PAY_TO (account id of the servicer, e.g. 0.0.11718059), PAYER_ACCOUNT_ID, PAYER_KEY_ENV (name of the env var
// holding the payer's ECDSA key, default BOX_CHALLENGER_KEY). Run: npm run box:x402-probe

import { createServer } from "node:http";
import express from "express";
import { x402Client } from "@x402/core/client";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { wrapFetchWithPayment } from "@x402/fetch";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme as ClientScheme } from "@x402/hedera/exact/client";
import { ExactHederaScheme as ServerScheme } from "@x402/hedera/exact/server";
import { PrivateKey } from "@hiero-ledger/sdk";
import { normalizePrivateKey } from "../../shared/src/normalizePrivateKey.js";

const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v;
};

async function main() {
  const payTo = need("PAY_TO");
  const payerAccount = need("PAYER_ACCOUNT_ID");
  const keyEnv = process.env.PAYER_KEY_ENV ?? "BOX_CHALLENGER_KEY";
  const amount = process.env.PRICE_TINYBAR ?? "1000000";

  const facilitator = new HTTPFacilitatorClient({ url: "https://api.testnet.blocky402.com" });
  const resourceServer = new x402ResourceServer(facilitator).register("hedera:testnet", new ServerScheme());
  const app = express();
  app.use(
    paymentMiddleware(
      { "GET /probe": { accepts: [{ scheme: "exact", network: "hedera:testnet", payTo, price: { asset: "0.0.0", amount } }], description: "probe" } },
      resourceServer,
    ),
  );
  app.get("/probe", (_req, res) => res.json({ ok: true, at: new Date().toISOString() }));
  const server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;

  const key = PrivateKey.fromStringECDSA(normalizePrivateKey(need(keyEnv), keyEnv).replace(/^0x/, ""));
  const signer = createClientHederaSigner(payerAccount, key, { network: "hedera:testnet" });
  // Spend controls refuse non-default assets unless listed: allow HBAR on testnet, capped per payment.
  const client = new x402Client()
    .register("hedera:*", new ClientScheme(signer))
    .setSpendControls({ allowedAssets: [{ network: "hedera:testnet", asset: "0.0.0", maxAmountPerPayment: "50000000" }] });
  const pay = wrapFetchWithPayment(fetch, client);

  const unpaid = await fetch(`http://127.0.0.1:${port}/probe`);
  console.log("unpaid request:", unpaid.status, "payment-required header present:", !!(unpaid.headers.get("payment-required") ?? unpaid.headers.get("PAYMENT-REQUIRED")));
  const paid = await pay(`http://127.0.0.1:${port}/probe`);
  console.log("paid request:", paid.status, await paid.text());
  for (const [k, v] of paid.headers) if (/payment/i.test(k)) console.log(`header ${k}: ${Buffer.from(v, "base64").toString("utf8").slice(0, 600) || v}`);
  server.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
