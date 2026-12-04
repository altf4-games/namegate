// Starts the servicer's coupon chain and returns; it does not wait for the ticks (box:run-chain follows them live).
// Env: BOND_SERVICER_ADDRESS. Run: npm run box:start-chain -- <first-delay-seconds>
// Reads the books back after the start and prints the first coupon time in IST.

import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { publicClient, report } from "../src/chain.js";
import { servicerAbi, servicerAddress } from "../src/servicer.js";

const ist = (s: number) => new Date((s + 19800) * 1000).toISOString().replace("T", " ").slice(0, 19) + " IST";

async function main() {
  const address = servicerAddress();
  const delay = BigInt(process.argv[2] ?? "");
  if (delay < 60n) throw new Error("Pass the first delay in seconds (at least 60).");
  const read = (functionName: string) => publicClient.readContract({ address, abi: servicerAbi, functionName: functionName as never });
  if (await read("running")) throw new Error("The chain is already running.");
  const started = await report(`start(${delay} s)`, () =>
    getWalletClient().writeContract({ address, abi: servicerAbi, functionName: "start", args: [delay], account: getIssuerAccount(), chain: undefined, gas: 2_500_000n }),
  );
  if (started.status !== "success") throw new Error("start reverted");
  const next = Number(await read("nextCouponAt"));
  console.log(`running: ${await read("running")}, couponsDone ${await read("couponsDone")}, period ${await read("period")} s, reserve ${await read("reserve")} tinybar, target ${await read("target")} tinybar`);
  console.log(`first coupon due ${ist(next)} (unix ${next})`);
}

main().catch((e) => { console.error(e); process.exit(1); });
