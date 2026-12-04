// After the last coupon: asks the servicer to pay arrears from whatever its reserve holds (anyone may call it), then
// reads the books back. Env: BOND_SERVICER_ADDRESS, HEDERA_OPERATOR_KEY (any funded account will do).
// Run: npm run box:settle-arrears

import { publicClient, report, walletFromEnv } from "../src/chain.js";
import { servicerAbi, servicerAddress } from "../src/servicer.js";

async function main() {
  const address = servicerAddress();
  const { account, client } = walletFromEnv("HEDERA_OPERATOR_KEY");
  const read = (functionName: string) => publicClient.readContract({ address, abi: servicerAbi, functionName: functionName as never });
  console.log(`before: couponsDone ${await read("couponsDone")} of ${await read("couponCount")}, reserve ${await read("reserve")}, arrears ${await read("arrears")}, sweep ${await read("sweep")}`);
  const out = await report("settleArrears()", () => client.writeContract({ address, abi: servicerAbi, functionName: "settleArrears", account, chain: undefined, gas: 400_000n }));
  if (out.status !== "success") process.exitCode = 1;
  console.log(`after:  reserve ${await read("reserve")}, arrears ${await read("arrears")}, sweep ${await read("sweep")}, totalToDistributor ${await read("totalToDistributor")}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
