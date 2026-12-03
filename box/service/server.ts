// The box's HTTP service: paid completions from a local model, receipts into a ledger on disk.
// Env: PAY_TO (servicer account id), LEDGER_DIR, LLM_URL (default http://127.0.0.1:8081), PORT (default 8402),
// PRICE_TINYBAR (default 1000000), PUBLIC_URL (shown in /info), BOND_SERVICER_ADDRESS, TPM_TRUST_ADDRESS.
// Settling receipts on chain also needs EK_HASH, BOX_TREASURY_KEY (pays the gas), TPM_SCRIPTS_DIR and TPM_KEY_DIR;
// without BOX_TREASURY_KEY the service still sells and records receipts but settles nothing.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.js";
import { llamaClient } from "./llm.js";
import { Ledger } from "./receipts.js";
import { settleNext } from "./batch.js";
import { realBatchChain } from "./chainDeps.js";
import { localTpmSigner } from "./tpmLocal.js";

const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v;
};

const dir = need("LEDGER_DIR");
mkdirSync(dir, { recursive: true });
const ledger = new Ledger(join(dir, "receipts.ndjson"), join(dir, "batches.ndjson"));
const port = Number(process.env.PORT ?? "8402");
const app = createApp({
  ledger,
  llm: llamaClient(process.env.LLM_URL ?? "http://127.0.0.1:8081"),
  payTo: need("PAY_TO"),
  priceTinybar: process.env.PRICE_TINYBAR ?? "1000000",
  info: {
    servicer: process.env.BOND_SERVICER_ADDRESS,
    trust: process.env.TPM_TRUST_ADDRESS,
    publicUrl: process.env.PUBLIC_URL,
  },
});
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
      await settleNext({ ledger, chain, sign, log: (l) => console.log(l) });
    } catch (e) {
      console.log(`batch job error: ${(e as Error).message}`);
    } finally {
      running = false;
    }
  }, everyMs);
  console.log(`settling receipts every ${everyMs / 1000}s`);
}
