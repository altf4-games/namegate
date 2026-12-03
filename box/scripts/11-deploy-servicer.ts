// Deploys BondServicer on Hedera testnet, wired to a TpmTrust, the chip's EK hash and NameGate's existing
// CouponDistributor, then funds its execution fund (HIP-1215 scheduling fees come out of the contract's balance).
// The issuer is the operator account (the human wrapper); the machine operator is a separate address.
//
// Env: TPM_TRUST_ADDRESS, COUPON_DISTRIBUTOR_ADDRESS, BOX_OPERATOR_ADDRESS,
//      optional COUPON_DUE_TINYBAR (default 100000000 = 1 HBAR), COUPON_PERIOD_SECONDS (90), COUPON_COUNT (3),
//      EXECUTION_FUND_HBAR (12).
// Run: npm run box:deploy-servicer

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { encodeDeployData, parseEther, type Abi } from "viem";
import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { publicClient, report } from "../src/chain.js";
import { trustAddress } from "../src/constants.js";
import { ekHashOf, ekModulusFromCert } from "../src/ek.js";
import { servicerAbi } from "../src/servicer.js";

const artifactPath = fileURLToPath(new URL("../out/BondServicer.sol/BondServicer.json", import.meta.url));
const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v as `0x${string}`;
};

async function main() {
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8")) as { abi: Abi; bytecode: { object: `0x${string}` } };
  const account = getIssuerAccount();
  const wallet = getWalletClient();
  const cert = Buffer.from(readFileSync(new URL("../test/data/ek.hex", import.meta.url), "utf8").trim(), "hex");
  const ekHash = ekHashOf(ekModulusFromCert(cert));
  const args = [
    trustAddress(), ekHash, need("COUPON_DISTRIBUTOR_ADDRESS"), account.address, need("BOX_OPERATOR_ADDRESS"),
    BigInt(process.env.COUPON_DUE_TINYBAR ?? "100000000"), BigInt(process.env.COUPON_PERIOD_SECONDS ?? "90"), BigInt(process.env.COUPON_COUNT ?? "3"),
  ] as const;
  console.log(`BondServicer: trust ${args[0]}, chip ${ekHash}\n  distributor ${args[2]}\n  issuer ${args[3]}, operator ${args[4]}\n  coupon ${args[5]} tinybar every ${args[6]} s, ${args[7]} coupons`);

  const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args });
  const deploy = await report("deploy BondServicer", () => wallet.sendTransaction({ account, chain: undefined, data, gas: 4_000_000n }));
  if (deploy.status !== "success") throw new Error("deployment reverted");
  const address = (await publicClient.getTransactionReceipt({ hash: deploy.hash })).contractAddress;
  if (!address) throw new Error("no contract address");
  console.log(`BondServicer: ${address}\n`);

  const fund = parseEther(process.env.EXECUTION_FUND_HBAR ?? "12");
  const funded = await report(`fundExecution(${process.env.EXECUTION_FUND_HBAR ?? "12"} HBAR)`, () =>
    wallet.writeContract({ address, abi: servicerAbi, functionName: "fundExecution", value: fund, account, chain: undefined, gas: 300_000n }),
  );
  if (funded.status !== "success") throw new Error("fundExecution reverted");

  const gasFund = await publicClient.readContract({ address, abi: servicerAbi, functionName: "gasFund" });
  const couponDue = await publicClient.readContract({ address, abi: servicerAbi, functionName: "couponDue" });
  console.log(`\nread back: gasFund = ${gasFund} tinybar, couponDue = ${couponDue} tinybar`);
}

main().catch((e) => { console.error(e); process.exit(1); });
