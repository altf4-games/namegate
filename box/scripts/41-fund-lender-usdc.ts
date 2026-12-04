// Associates USDC with each lender agent's own Hedera account so it can receive USDC (from the Circle faucet) and pay for
// inference over x402. Needs LENDER_A_PRIVATE_KEY and LENDER_B_PRIVATE_KEY. Run: npm run box:fund-lenders -- associate
// The lenders are funded by the faucet, not by the borrower's treasury: a transfer from the treasury would be a funding
// link between lender and borrower that a mirror-node reader can see.

import { AccountId, TokenAssociateTransaction, TokenId } from "@hashgraph/sdk";
import { hederaClient } from "../service/hcsHedera.js";

const USDC = "0.0.429274";
const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v;
};

async function associate() {
  for (const [keyEnv, account] of [["LENDER_A_PRIVATE_KEY", "0.0.11723154"], ["LENDER_B_PRIVATE_KEY", "0.0.11723166"]] as const) {
    const client = hederaClient({ network: "testnet", accountId: account, privateKeyHex: need(keyEnv) });
    const tx = await new TokenAssociateTransaction().setAccountId(AccountId.fromString(account)).setTokenIds([TokenId.fromString(USDC)]).execute(client);
    const rc = await tx.getReceipt(client);
    console.log(`${account} associated USDC: ${rc.status.toString()}  ${tx.transactionId.toString()}`);
    client.close();
  }
}

const mode = process.argv[2];
(mode === "associate" ? associate() : Promise.reject(new Error("usage: associate")))
  .then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
