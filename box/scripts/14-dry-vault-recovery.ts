// A vault that cannot cover an execution stalls the chain; refund it and `kick` brings the chain back. Then the
// bond matures with arrears (empty reserve) and `settleArrears` pays them after a top-up.
//
// Run against a servicer deployed with an underfunded vault and an empty reserve, for example:
//   FEE_VAULT_HBAR=2 COUPON_COUNT=2 COUPON_PERIOD_SECONDS=60 npm run box:deploy-servicer
// then: BOND_SERVICER_ADDRESS=<servicer> npm run box:dry-vault
// Steps: start; wait until the first tick is overdue (the scheduled call fails INSUFFICIENT_PAYER_BALANCE at its due
// second); refund the vault; kick; both ticks run with an empty reserve (arrears accrue, bond matures); top up the
// reserve; settleArrears pays the arrears to the distributor.
// Env: REFUND_HBAR (12), TOPUP_HBAR (2).

import { parseEther } from "viem";
import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { publicClient, report } from "../src/chain.js";
import { MIRROR_NODE_TESTNET } from "../src/constants.js";
import { readEventsOf } from "../src/logs.js";
import { servicerAbi, servicerAddress } from "../src/servicer.js";
import { books } from "./12-servicer-revenue.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(label: string, check: () => Promise<boolean>, timeoutS: number) {
  for (let waited = 0; waited < timeoutS; waited += 5) {
    if (await check()) return;
    await sleep(5000);
  }
  throw new Error(`timed out waiting for: ${label}`);
}

async function main() {
  const address = servicerAddress();
  const account = getIssuerAccount();
  const wallet = getWalletClient();
  const read = <T>(functionName: string) => publicClient.readContract({ address, abi: servicerAbi, functionName: functionName as never }) as Promise<T>;
  const vault = await read<`0x${string}`>("vault");
  const distributor = await read<`0x${string}`>("distributor");
  const distBefore = await publicClient.getBalance({ address: distributor });
  const vaultStart = await publicClient.getBalance({ address: vault });
  console.log(`servicer ${address}\nvault ${vault} holds ${vaultStart} wei\nbooks before:`, await books(address));

  // Resumable: a run that stopped after the start leaves the chain stalled, which is the state this script needs.
  if (!(await read<boolean>("running"))) {
    const started = await report("start(45 s)", () =>
      wallet.writeContract({ address, abi: servicerAbi, functionName: "start", args: [45n], account, chain: undefined, gas: 2_500_000n }),
    );
    if (started.status !== "success") throw new Error("start reverted");
  } else {
    console.log("chain already started; continuing from its current state");
  }
  const due = Number(await read<bigint>("nextCouponAt"));
  console.log(`first tick due at ${due}`);

  await waitUntil("the chain to count as stalled", () => read<boolean>("stalled"), 600);
  // The global feed is busy: without the CONTRACTCALL filter a page of 50 can end before the due second.
  console.log("\nstalled() is true. What the mirror node recorded at the due second:");
  const body = (await (await fetch(`${MIRROR_NODE_TESTNET}/transactions?timestamp=gte:${due}.000000000&timestamp=lte:${due + 10}.000000000&transactiontype=contractcall&limit=25`)).json()) as {
    transactions: { consensus_timestamp: string; name: string; result: string; scheduled: boolean; charged_tx_fee: number }[];
  };
  const failed = body.transactions.filter((t) => t.scheduled);
  for (const t of failed) console.log(`  ${t.consensus_timestamp}  ${t.name}  ${t.result}  fee ${t.charged_tx_fee}`);
  if (failed.length === 0) throw new Error("no scheduled transaction at the due second");
  console.log("couponsDone:", await read<bigint>("couponsDone"), " running:", await read<boolean>("running"));

  try {
    await publicClient.simulateContract({ address, abi: servicerAbi, functionName: "kick", account });
    console.log("kick() simulates fine while the vault is still dry (it will schedule, the next tick would fail again)");
  } catch (e) {
    console.log("kick() simulation:", (e as Error).message.split("\n")[0]);
  }

  const refund = parseEther(process.env.REFUND_HBAR ?? "12");
  const refunded = await report(`refund the vault with ${process.env.REFUND_HBAR ?? "12"} HBAR`, () =>
    wallet.sendTransaction({ account, chain: undefined, to: vault, value: refund, gas: 100_000n }),
  );
  if (refunded.status !== "success") throw new Error("refund failed");
  const kicked = await report("kick()", () =>
    wallet.writeContract({ address, abi: servicerAbi, functionName: "kick", account, chain: undefined, gas: 2_500_000n }),
  );
  if (kicked.status !== "success") throw new Error("kick reverted");
  console.log("after kick: scheduleSeq", await read<bigint>("scheduleSeq"), " stalled", await read<boolean>("stalled"), " running", await read<boolean>("running"));

  const total = Number(await read<bigint>("couponCount"));
  await waitUntil("all ticks", async () => (await readEventsOf(servicerAbi as never, address, "CouponPaid")).length >= total, 600);
  for (const e of await readEventsOf(servicerAbi as never, address, "CouponPaid"))
    console.log(`tick at consensus ${e.timestamp}: CouponPaid(index ${e.args.index}, due ${e.args.due}, paid ${e.args.paid}, shortfall ${e.args.shortfall})`);
  console.log("books after the ticks:", await books(address));

  const topup = parseEther(process.env.TOPUP_HBAR ?? "2");
  const topped = await report(`topUpReserve(${process.env.TOPUP_HBAR ?? "2"} HBAR)`, () =>
    wallet.writeContract({ address, abi: servicerAbi, functionName: "topUpReserve", value: topup, account, chain: undefined, gas: 200_000n }),
  );
  if (topped.status !== "success") throw new Error("top-up reverted");
  const settled = await report("settleArrears()", () =>
    wallet.writeContract({ address, abi: servicerAbi, functionName: "settleArrears", account, chain: undefined, gas: 400_000n }),
  );
  if (settled.status !== "success") throw new Error("settleArrears reverted");
  const [ev] = await readEventsOf(servicerAbi as never, address, "ArrearsSettled");
  console.log(`ArrearsSettled(paid ${ev?.args.paid}, remaining ${ev?.args.remaining})`);

  const distAfter = await publicClient.getBalance({ address: distributor });
  console.log(`\ndistributor balance change: ${(distAfter - distBefore) / 10_000_000_000n} tinybar; servicer totalToDistributor: ${await read<bigint>("totalToDistributor")}`);
  console.log(`vault change: ${(await publicClient.getBalance({ address: vault })) - vaultStart} wei`);
  console.log("final books:", await books(address));
}

main().catch((e) => { console.error(e); process.exit(1); });
