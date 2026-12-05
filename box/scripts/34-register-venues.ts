// Gives the two non-person participants of the bond auction real ENS names, so the compliance mirror authorises them
// from records read on-chain over CCIP, the same way it authorises the lender agents:
//   boxbondseller.namegate.eth   owned by the seller account (the Hedera operator address)
//   boxbondauction.namegate.eth  owned by the auction contract's address, predicted with the factory's getAddress
// The issuer writes the four compliance keys (it is the KYC provider for these venues). No mandate keys: venues do not bid.
// Per-key grants only; the issuer holds no name-wide grant on these names.
// Run after `npm run box:auction -- plan`: npm run box:register-venues

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { encodeFunctionData, namehash } from "viem";
import { sepolia } from "viem/chains";
import { publicClient, getWalletClient, getIssuerAccount } from "../../ens/src/client.js";
import { userRegistryAbi, permissionedResolverAbi, INVESTOR_ROLE_BITMAP } from "../../ens/src/abi.js";
import { PARENT_NAME, COMPLIANCE_KEYS } from "../../ens/src/constants.js";
import { dnsEncodeName } from "../../ens/src/dnsEncode.js";
import { beaconAbi } from "../../ens/src/beacon.js";
import { confirmTransaction } from "../../shared/src/tx.js";
import { getIssuerAccount as hederaIssuer } from "../../hedera/src/client.js";

const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v as `0x${string}`;
};
const EXPIRY_DAY = "2027-03-01";
const EXPIRY = BigInt(Date.UTC(2027, 2, 1) / 1000);

async function main() {
  const state = JSON.parse(readFileSync(fileURLToPath(new URL(process.env.AUCTION_STATE_FILE ?? "auction-state.json", new URL("../", import.meta.url))), "utf8")) as { predictedAuction?: `0x${string}` };
  if (!state.predictedAuction) throw new Error("run `npm run box:auction -- plan` first");
  const registry = need("ISSUER_USER_REGISTRY_ADDRESS");
  const resolver = need("ISSUER_RESOLVER_ADDRESS");
  const beacon = need("BEACON_ADDRESS");
  const wallet = getWalletClient();
  const issuer = getIssuerAccount();
  // VENUE_AUCTION_LABEL: a new auction needs a new name (a registered label cannot be handed to another owner).
  // ONLY=auction skips the seller, whose name is already registered and published.
  const all = [
    { label: "boxbondseller", owner: hederaIssuer().address },
    { label: process.env.VENUE_AUCTION_LABEL ?? "boxbondauction", owner: state.predictedAuction },
  ];
  const venues = process.env.ONLY === "auction" ? all.slice(1) : all;
  const send = async (label: string, fn: () => Promise<`0x${string}`>) => {
    let hash: `0x${string}` | undefined;
    for (let i = 0; i < 12 && !hash; i++) {
      try { hash = await fn(); } catch (e) {
        if (!/in-flight transaction limit/i.test((e as Error).message ?? "")) throw e;
        await new Promise((r) => setTimeout(r, 6000));
      }
    }
    if (!hash) throw new Error(`${label}: refused repeatedly`);
    const r = await confirmTransaction(publicClient, hash, label);
    console.log(`OK ${label}  gas ${r.gasUsed}  tx ${hash}`);
    return r;
  };
  for (const v of venues) {
    const name = `${v.label}.${PARENT_NAME}`;
    const node = namehash(name);
    const dns = dnsEncodeName(name);
    console.log(`\n=== ${name} -> ${v.owner}`);
    const owner = await publicClient.readContract({ address: registry, abi: userRegistryAbi, functionName: "findOwner", args: [v.label] }).catch(() => "0x0000000000000000000000000000000000000000");
    if ((owner as string).toLowerCase() !== v.owner.toLowerCase()) {
      await send(`register ${v.label}`, () => wallet.writeContract({ address: registry, abi: userRegistryAbi, functionName: "register", args: [v.label, v.owner, "0x0000000000000000000000000000000000000000", resolver, INVESTOR_ROLE_BITMAP, EXPIRY], chain: sepolia, account: issuer }));
    }
    // Per-key grants to the issuer, then write; no name-wide grant is ever made.
    for (const key of Object.values(COMPLIANCE_KEYS)) {
      await send(`issuer may write ${key}`, () => wallet.writeContract({ address: resolver, abi: permissionedResolverAbi, functionName: "authorizeTextRoles", args: [dns, key, issuer.address, true], chain: sepolia, account: issuer }));
    }
    const texts: [string, string][] = [[COMPLIANCE_KEYS.kyc, "verified"], [COMPLIANCE_KEYS.jurisdiction, "US"], [COMPLIANCE_KEYS.accreditationExpiry, EXPIRY_DAY], [COMPLIANCE_KEYS.lockupUntil, "2026-01-01"]];
    const calls = texts.map(([k, val]) => encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: [node, k, val] }));
    await send(`set compliance records on ${v.label}`, () => wallet.writeContract({ address: resolver, abi: permissionedResolverAbi, functionName: "multicall", args: [calls], chain: sepolia, account: issuer }));
    const fee = (await publicClient.readContract({ address: beacon, abi: beaconAbi() as never, functionName: "quote", args: [v.label] })) as bigint;
    await send(`compliance publish ${v.label} (fee ${fee} wei)`, () => wallet.writeContract({ address: beacon, abi: beaconAbi() as never, functionName: "publish", args: [v.label], value: fee + fee / 5n, chain: sepolia, account: issuer }));
    console.log(`published at ${new Date().toISOString()}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
