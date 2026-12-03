// Starts the servicer's HIP-1215 chain and follows it: reads each coupon tick back from the mirror node as the
// Schedule Service executes it, with consensus timestamps, gas, and the contract's books before and after.
//
// Optional rescue between ticks (RESCUE_TINYBAR): after the first tick that comes up short, settle one more
// TPM-signed batch of that size, so the next tick can pay due plus arrears.
// Run: npm run box:run-chain [-- <first-delay-seconds>]

import { spawnSync } from "node:child_process";
import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { publicClient, report } from "../src/chain.js";
import { MIRROR_NODE_TESTNET } from "../src/constants.js";
import { readEventsOf } from "../src/logs.js";
import { servicerAbi, servicerAddress } from "../src/servicer.js";
import { books } from "./12-servicer-revenue.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitForTicks(address: `0x${string}`, count: number, timeoutS: number) {
  for (let waited = 0; waited < timeoutS; waited += 5) {
    const paid = await readEventsOf(servicerAbi as never, address, "CouponPaid");
    if (paid.length >= count) return paid;
    await sleep(5000);
  }
  throw new Error(`only saw fewer than ${count} CouponPaid events before the timeout`);
}

async function main() {
  const address = servicerAddress();
  const delay = BigInt(process.argv[2] ?? "45");
  const total = Number(await publicClient.readContract({ address, abi: servicerAbi, functionName: "couponCount" }));
  const period = Number(await publicClient.readContract({ address, abi: servicerAbi, functionName: "period" }));
  const distributor = (await publicClient.readContract({ address, abi: servicerAbi, functionName: "distributor" })) as `0x${string}`;
  const distBefore = await publicClient.getBalance({ address: distributor });
  console.log("books before:", await books(address));

  const started = await report(`start(${delay} s)`, () =>
    getWalletClient().writeContract({ address, abi: servicerAbi, functionName: "start", args: [delay], account: getIssuerAccount(), chain: undefined, gas: 2_500_000n }),
  );
  if (started.status !== "success") throw new Error("start reverted");

  let seen = 0;
  for (let n = 1; n <= total; n++) {
    const events = await waitForTicks(address, n, Number(delay) + period * n + 120);
    const e = events[n - 1]!;
    console.log(`\ntick ${n}/${total} at consensus ${e.timestamp}: CouponPaid(index ${e.args.index}, due ${e.args.due}, paid ${e.args.paid}, shortfall ${e.args.shortfall})`);
    console.log("books:", await books(address));
    seen = n;
    const rescue = process.env.RESCUE_TINYBAR;
    if (rescue && BigInt(e.args.shortfall as bigint) > 0n && n < total) {
      console.log(`\nshortfall ${e.args.shortfall}: settling a rescue batch of ${rescue} tinybar before the next tick`);
      const r = spawnSync("npm", ["run", "-s", "box:servicer-revenue", "--", rescue], { stdio: "inherit", env: process.env });
      if (r.status !== 0) throw new Error("rescue batch failed");
    }
  }

  // What the Schedule Service executed against the servicer, with the fee it charged the contract. The mirror's
  // contract-results endpoint does not list scheduled executions, so read them as transactions.
  const contract = (await (await fetch(`${MIRROR_NODE_TESTNET}/contracts/${address}`)).json()) as { contract_id: string };
  const txs = (await (await fetch(`${MIRROR_NODE_TESTNET}/transactions?account.id=${contract.contract_id}&order=asc&limit=100`)).json()) as {
    transactions: { consensus_timestamp: string; name: string; result: string; scheduled: boolean; transaction_id: string; charged_tx_fee: number; transfers: { account: string; amount: number }[] }[];
  };
  console.log(`\nscheduled executions against ${contract.contract_id} (mirror node):`);
  for (const t of txs.transactions.filter((x) => x.scheduled)) {
    const own = t.transfers.filter((x) => x.account === contract.contract_id).reduce((n, x) => n + x.amount, 0);
    console.log(`  ${t.consensus_timestamp}  ${t.name}  ${t.result}  fee charged ${t.charged_tx_fee}  servicer net transfer ${own} tinybar  ${t.transaction_id}`);
  }

  const distAfter = await publicClient.getBalance({ address: distributor });
  const paid = await publicClient.readContract({ address, abi: servicerAbi, functionName: "totalToDistributor" });
  console.log(`\ndistributor balance change: ${(distAfter - distBefore) / 10_000_000_000n} tinybar; servicer totalToDistributor: ${paid}`);
  console.log(`ticks seen: ${seen}/${total}; final books:`, await books(address));
  console.log("running:", await publicClient.readContract({ address, abi: servicerAbi, functionName: "running" }));
}

main().catch((e) => { console.error(e); process.exit(1); });
