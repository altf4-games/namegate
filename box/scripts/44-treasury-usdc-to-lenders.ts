// Sends 2 USDC (testnet, 0.0.429274) from the box treasury to each lender agent's own account, so the agents can pay for
// their model calls. Runs on the box, where the treasury key lives (env BOX_TREASURY_KEY, optional BOX_TREASURY_ACCOUNT).
// The destinations and the amount are fixed in this file, and it reads each balance back from the mirror node.
// This IS a funding link from the borrower's treasury to the lenders, visible on the mirror node: it is the user's decision
// of 2026-12-04, taken because the Circle faucet credit was late, and it is stated in the README.

import { AccountId, TokenId, TransferTransaction } from "@hashgraph/sdk";
import { privateKeyToAccount } from "viem/accounts";
import { accountIdForEvmAddress, hederaClient } from "../service/hcsHedera.js";

const USDC = "0.0.429274";
const UNITS_EACH = 2_000_000; // 2 USDC (6 decimals)
const LENDERS = ["0.0.11723154", "0.0.11723166"] as const; // lendera, lenderb
const MIRROR = process.env.MIRROR_NODE ?? "https://testnet.mirrornode.hedera.com";

const balance = async (account: string): Promise<number> => {
  const r = await fetch(`${MIRROR}/api/v1/tokens/${USDC}/balances?account.id=${account}`);
  const j = (await r.json()) as { balances: Array<{ balance: number }> };
  return j.balances[0]?.balance ?? 0;
};

async function main() {
  const key = process.env.BOX_TREASURY_KEY;
  if (!key) throw new Error("Missing BOX_TREASURY_KEY");
  const treasury = process.env.BOX_TREASURY_ACCOUNT ?? (await accountIdForEvmAddress(MIRROR, privateKeyToAccount(key as `0x${string}`).address));
  const before = { treasury: await balance(treasury), a: await balance(LENDERS[0]), b: await balance(LENDERS[1]) };
  console.log(`before: treasury ${treasury} ${before.treasury}, lendera ${before.a}, lenderb ${before.b} (units)`);
  if (before.treasury < UNITS_EACH * 2) throw new Error("treasury holds less than 4 USDC; nothing sent");
  const client = hederaClient({ network: "testnet", accountId: treasury, privateKeyHex: key });
  const tx = new TransferTransaction().addTokenTransfer(TokenId.fromString(USDC), AccountId.fromString(treasury), -UNITS_EACH * 2);
  for (const l of LENDERS) tx.addTokenTransfer(TokenId.fromString(USDC), AccountId.fromString(l), UNITS_EACH);
  const resp = await tx.execute(client);
  const rc = await resp.getReceipt(client);
  console.log(`transfer ${rc.status.toString()}  ${resp.transactionId.toString()}`);
  client.close();
  for (let i = 0; i < 20; i++) {
    const after = { treasury: await balance(treasury), a: await balance(LENDERS[0]), b: await balance(LENDERS[1]) };
    if (after.a === before.a + UNITS_EACH && after.b === before.b + UNITS_EACH) {
      console.log(`after: treasury ${after.treasury}, lendera ${after.a}, lenderb ${after.b} (units)`);
      return;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("balances did not update on the mirror node within 60 s");
}
main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
