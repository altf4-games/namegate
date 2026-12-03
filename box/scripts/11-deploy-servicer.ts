// Deploys a FeeVault and a BondServicer on Hedera testnet, wired to a TpmTrust, the chip's EK hash and NameGate's
// existing CouponDistributor. The vault pays the HIP-1215 scheduling fees and signs each schedule, so the servicer's
// balance is never touched by fees; it is bound to the servicer once and funded with HBAR.
// The issuer is the operator account (the human wrapper); the machine operator is a separate address.
//
// Env: TPM_TRUST_ADDRESS, COUPON_DISTRIBUTOR_ADDRESS, BOX_OPERATOR_ADDRESS,
//      optional COUPON_DUE_TINYBAR (default 100000000 = 1 HBAR), COUPON_PERIOD_SECONDS (90), COUPON_COUNT (3),
//      FEE_VAULT_HBAR (12).
// Run: npm run box:deploy-servicer

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { encodeDeployData, parseEther, type Abi } from "viem";
import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { publicClient, report } from "../src/chain.js";
import { trustAddress } from "../src/constants.js";
import { ekHashOf, ekModulusFromCert } from "../src/ek.js";
import { servicerAbi, vaultAbi } from "../src/servicer.js";

const artifactPath = fileURLToPath(new URL("../out/BondServicer.sol/BondServicer.json", import.meta.url));
const vaultArtifactPath = fileURLToPath(new URL("../out/FeeVault.sol/FeeVault.json", import.meta.url));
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
  // The vault first: the servicer's constructor needs its address, and the vault is bound to the servicer afterwards.
  const vaultArtifact = JSON.parse(readFileSync(vaultArtifactPath, "utf-8")) as { abi: Abi; bytecode: { object: `0x${string}` } };
  const vaultDeploy = await report("deploy FeeVault", () =>
    wallet.sendTransaction({ account, chain: undefined, data: encodeDeployData({ abi: vaultArtifact.abi, bytecode: vaultArtifact.bytecode.object }), gas: 1_500_000n }),
  );
  if (vaultDeploy.status !== "success") throw new Error("vault deployment reverted");
  const vault = (await publicClient.getTransactionReceipt({ hash: vaultDeploy.hash })).contractAddress;
  if (!vault) throw new Error("no vault address");
  console.log(`FeeVault: ${vault}\n`);

  const args = [
    trustAddress(), ekHash, need("COUPON_DISTRIBUTOR_ADDRESS"), vault, account.address, need("BOX_OPERATOR_ADDRESS"),
    BigInt(process.env.COUPON_DUE_TINYBAR ?? "100000000"), BigInt(process.env.COUPON_PERIOD_SECONDS ?? "90"), BigInt(process.env.COUPON_COUNT ?? "3"),
  ] as const;
  console.log(`BondServicer: trust ${args[0]}, chip ${ekHash}\n  distributor ${args[2]}, fee vault ${args[3]}\n  issuer ${args[4]}, operator ${args[5]}\n  coupon ${args[6]} tinybar every ${args[7]} s, ${args[8]} coupons`);

  const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args });
  const deploy = await report("deploy BondServicer", () => wallet.sendTransaction({ account, chain: undefined, data, gas: 4_000_000n }));
  if (deploy.status !== "success") throw new Error("deployment reverted");
  const address = (await publicClient.getTransactionReceipt({ hash: deploy.hash })).contractAddress;
  if (!address) throw new Error("no contract address");
  console.log(`BondServicer: ${address}\n`);

  const bound = await report("vault.bind(servicer)", () =>
    wallet.writeContract({ address: vault, abi: vaultAbi, functionName: "bind", args: [address], account, chain: undefined, gas: 150_000n }),
  );
  if (bound.status !== "success") throw new Error("bind reverted");

  const hbar = process.env.FEE_VAULT_HBAR ?? "12";
  const funded = await report(`fund the vault with ${hbar} HBAR`, () =>
    wallet.sendTransaction({ account, chain: undefined, to: vault, value: parseEther(hbar), gas: 100_000n }),
  );
  if (funded.status !== "success") throw new Error("funding the vault failed");

  const boundTo = await publicClient.readContract({ address: vault, abi: vaultAbi, functionName: "servicer" });
  const couponDue = await publicClient.readContract({ address, abi: servicerAbi, functionName: "couponDue" });
  const vaultOnServicer = await publicClient.readContract({ address, abi: servicerAbi, functionName: "vault" });
  console.log(`\nread back: vault.servicer = ${boundTo}, servicer.vault = ${vaultOnServicer}, vault balance = ${await publicClient.getBalance({ address: vault })} wei, couponDue = ${couponDue} tinybar`);
}

main().catch((e) => { console.error(e); process.exit(1); });
