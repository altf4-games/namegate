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
  const vault = (await publicClient.readContract({ address, abi: servicerAbi, functionName: "vault" })) as `0x${string}`;
  const distBefore = await publicClient.getBalance({ address: distributor });
  const vaultBefore = await publicClient.getBalance({ address: vault });
  const servicerBefore = await publicClient.getBalance({ address });
  console.log(`vault ${vault} holds ${vaultBefore} wei; servicer holds ${servicerBefore} wei`);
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
    console.log("books:", await books(address), `\n  servicer balance ${await publicClient.getBalance({ address })} wei, vault balance ${await publicClient.getBalance({ address: vault })} wei`);
    seen = n;
    const rescue = process.env.RESCUE_TINYBAR;
    if (rescue && BigInt(e.args.shortfall as bigint) > 0n && n < total) {
      console.log(`\nshortfall ${e.args.shortfall}: settling a rescue batch of ${rescue} tinybar before the next tick`);
      const r = spawnSync("npm", ["run", "-s", "box:servicer-revenue", "--", rescue], { stdio: "inherit", env: process.env });
      if (r.status !== 0) throw new Error("rescue batch failed");
    }
  }

  // Each tick as the mirror node recorded it: who paid the scheduling fee, and what the servicer's own balance did.
  // (The contract-results endpoint does not list scheduled executions, and account filters did not surface them,
  // so each tick is looked up by its consensus timestamp.)
  const contract = (await (await fetch(`${MIRROR_NODE_TESTNET}/contracts/${address}`)).json()) as { contract_id: string };
  const vaultId = ((await (await fetch(`${MIRROR_NODE_TESTNET}/contracts/${vault}`)).json()) as { contract_id: string }).contract_id;
  console.log(`\nscheduled ticks (mirror node), servicer ${contract.contract_id}, vault ${vaultId}:`);
  const ticks = await readEventsOf(servicerAbi as never, address, "CouponPaid");
  for (const e of ticks) {
    const body = (await (await fetch(`${MIRROR_NODE_TESTNET}/transactions?timestamp=${e.timestamp}`)).json()) as {
      transactions: { name: string; result: string; scheduled: boolean; charged_tx_fee: number; transfers: { account: string; amount: number }[] }[];
    };
    for (const t of body.transactions) {
      const payer = t.transfers.find((x) => x.amount < 0 && x.account !== contract.contract_id && x.amount === -t.charged_tx_fee)?.account;
      const own = t.transfers.filter((x) => x.account === contract.contract_id).reduce((n, x) => n + x.amount, 0);
      console.log(`  ${e.timestamp}  ${t.name}  ${t.result}  scheduled ${t.scheduled}  fee ${t.charged_tx_fee} paid by ${payer ?? "?"}  servicer net transfer ${own} tinybar`);
    }
  }
  console.log(`vault balance change: ${(await publicClient.getBalance({ address: vault })) - vaultBefore} wei (fees paid by the vault)`);

  const distAfter = await publicClient.getBalance({ address: distributor });
  const paid = await publicClient.readContract({ address, abi: servicerAbi, functionName: "totalToDistributor" });
  console.log(`\ndistributor balance change: ${(distAfter - distBefore) / 10_000_000_000n} tinybar; servicer totalToDistributor: ${paid}`);
  console.log(`ticks seen: ${seen}/${total}; final books:`, await books(address));
  console.log("running:", await publicClient.readContract({ address, abi: servicerAbi, functionName: "running" }));
}

main().catch((e) => { console.error(e); process.exit(1); });
