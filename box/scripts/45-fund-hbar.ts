// Sends HBAR from the operator account to another Hedera account (for gas: HCS posts, settleBatch), then reads
// both balances back from the mirror node.
//
// Run: node --env-file=.env --import tsx box/scripts/45-fund-hbar.ts <0.0.account> <hbar>
// Env: HEDERA_OPERATOR_KEY (operator 0.0.10369499). Prints transaction ids and balances only, never a key.

import { AccountId, Hbar, TransferTransaction } from "@hashgraph/sdk";
import { normalizePrivateKey } from "../../shared/src/normalizePrivateKey.js";
import { hederaClient } from "../service/hcsHedera.js";

const OPERATOR = "0.0.10369499";
const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";

async function balance(id: string): Promise<number> {
  const j = await (await fetch(`${MIRROR}/balances?account.id=${id}`)).json();
  return Number(j.balances?.[0]?.balance ?? NaN) / 1e8;
}

async function main() {
  const [to, amount] = process.argv.slice(2);
  if (!/^0\.0\.\d+$/.test(to ?? "") || !(Number(amount) > 0) || Number(amount) > 100) {
    console.error("usage: 45-fund-hbar.ts <0.0.account> <hbar, at most 100>");
    process.exit(1);
  }
  const key = process.env.HEDERA_OPERATOR_KEY;
  if (!key) throw new Error("HEDERA_OPERATOR_KEY is not set");
  const client = hederaClient({ network: "testnet", accountId: OPERATOR, privateKeyHex: normalizePrivateKey(key, "HEDERA_OPERATOR_KEY") });
  const before = await balance(to);
  const resp = await new TransferTransaction()
    .addHbarTransfer(AccountId.fromString(OPERATOR), new Hbar(-Number(amount)))
    .addHbarTransfer(AccountId.fromString(to), new Hbar(Number(amount)))
    .execute(client);
  const receipt = await resp.getReceipt(client);
  console.log(`transfer ${amount} HBAR ${OPERATOR} -> ${to}: ${receipt.status.toString()} tx ${resp.transactionId.toString()}`);
  await new Promise((r) => setTimeout(r, 6000));
  console.log(`${to}: ${before} -> ${await balance(to)} HBAR (mirror node); operator now ${await balance(OPERATOR)} HBAR`);
  client.close();
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
