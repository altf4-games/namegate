// Registers the lender agents' ENS names under namegate.eth on Sepolia and writes what the beacons read:
//   - each agent name is OWNED BY THE AGENT'S ADDRESS (so the registry binds the verdict to the key that bids);
//   - the compliance records the existing NameGate beacon reads (so the existing mirror authorises the agent);
//   - the mandate records (`mandate.max-price`, `mandate.max-exposure`) the new MandateBeacon reads.
// It then publishes both beacons so CCIP carries them to Hedera (about 19 minutes in the one sample measured).
//
// HONEST SCOPE: here the records are written by the issuer key, which holds the resolver's admin roles, standing in
// for each agent's human. "Only the human can write the mandate" holds only once the issuer's root roles are migrated
// to per-name roles and the human is granted SET_TEXT on the name (NameGate's script 14 does this for compliance
// records); this script does not do that.
//
// Env: LENDER_A_PRIVATE_KEY, LENDER_B_PRIVATE_KEY (only their addresses are used here), MANDATE_BEACON_ADDRESS, BEACON_ADDRESS,
//   ISSUER_*; run: npm run box:register-agents

import { encodeFunctionData, namehash, parseEther } from "viem";
import { labelhash } from "viem/ens";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { publicClient, getWalletClient, getIssuerAccount } from "../../ens/src/client.js";
import { userRegistryAbi, permissionedResolverAbi, INVESTOR_ROLE_BITMAP } from "../../ens/src/abi.js";
import { PARENT_NAME, COMPLIANCE_KEYS, RESOLVER_ROLES } from "../../ens/src/constants.js";
import { dnsEncodeName } from "../../ens/src/dnsEncode.js";
import { beaconAbi } from "../../ens/src/beacon.js";
import { normalizePrivateKey } from "../../shared/src/normalizePrivateKey.js";
import { confirmTransaction } from "../../shared/src/tx.js";
import { assertUsableLabel } from "../../ens/src/label.js";
import { getIssuerAccount as hederaIssuer, getWalletClient as hederaWallet } from "../../hedera/src/client.js";
import { publicClient as hederaPublic, report } from "../src/chain.js";

const EXPIRY_DAY = "2027-03-01";
const EXPIRY = BigInt(Date.UTC(2027, 2, 1) / 1000);

const mandateBeaconAbi = [
  { type: "function", name: "quote", stateMutability: "view", inputs: [{ name: "label", type: "string" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "publish", stateMutability: "payable", inputs: [{ name: "label", type: "string" }], outputs: [{ type: "bytes32" }] },
] as const;

interface Agent { label: string; keyEnv: string; maxPrice: string; maxExposure: string }
const AGENTS: Agent[] = [
  // tinybar per whole bond token, and tinybar in total
  { label: "lendera", keyEnv: "LENDER_A_PRIVATE_KEY", maxPrice: "30000000", maxExposure: "300000000" },
  { label: "lenderb", keyEnv: "LENDER_B_PRIVATE_KEY", maxPrice: "20000000", maxExposure: "100000000" },
];

const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v;
};

async function main() {
  const registry = need("ISSUER_USER_REGISTRY_ADDRESS") as `0x${string}`;
  const resolver = need("ISSUER_RESOLVER_ADDRESS") as `0x${string}`;
  const mandateBeacon = need("MANDATE_BEACON_ADDRESS") as `0x${string}`;
  const complianceBeacon = need("BEACON_ADDRESS") as `0x${string}`;
  const wallet = getWalletClient();
  const issuer = getIssuerAccount();
  const fundHbar = BigInt(process.env.AGENT_FUND_HBAR ?? "12");

  for (const a of AGENTS) {
    assertUsableLabel(a.label);
    const agent = privateKeyToAccount(normalizePrivateKey(need(a.keyEnv), a.keyEnv)).address;
    const node = namehash(`${a.label}.${PARENT_NAME}`);
    console.log(`\n=== ${a.label}.${PARENT_NAME} -> agent ${agent}`);

    // Hedera gas money for the agent (a hollow account is created on first transfer).
    const bal = await hederaPublic.getBalance({ address: agent });
    if (bal < parseEther(String(fundHbar)) / 2n) {
      const o = await report(`fund ${a.label} with ${fundHbar} HBAR`, () =>
        hederaWallet().sendTransaction({ account: hederaIssuer(), chain: undefined, to: agent, value: parseEther(String(fundHbar)), gas: 1_500_000n }),
      );
      if (o.status !== "success") throw new Error("funding failed");
    }

    const owner = await publicClient.readContract({ address: registry, abi: userRegistryAbi, functionName: "findOwner", args: [a.label] }).catch(() => "0x0000000000000000000000000000000000000000");
    if ((owner as string).toLowerCase() === agent.toLowerCase()) {
      console.log("already registered to the agent");
    } else {
      const hash = await wallet.writeContract({
        address: registry, abi: userRegistryAbi, functionName: "register",
        args: [a.label, agent, "0x0000000000000000000000000000000000000000", resolver, INVESTOR_ROLE_BITMAP, EXPIRY],
        chain: sepolia, account: issuer,
      });
      await confirmTransaction(publicClient, hash, `register ${a.label}`);
      console.log(`registered, tx ${hash}`);
    }

    // The issuer's root-level text grant was migrated to per-name grants (NameGate script 14), so a new name needs
    // its own grant before anything can be written to it.
    const grant = await wallet.writeContract({
      address: resolver, abi: permissionedResolverAbi, functionName: "authorizeNameRoles",
      args: [dnsEncodeName(`${a.label}.${PARENT_NAME}`), RESOLVER_ROLES.SET_TEXT, issuer.address, true],
      chain: sepolia, account: issuer,
    });
    await confirmTransaction(publicClient, grant, `grant SET_TEXT on ${a.label} to the issuer`);
    console.log(`SET_TEXT granted to the issuer on ${a.label}, tx ${grant}`);

    const texts: [string, string][] = [
      [COMPLIANCE_KEYS.kyc, "verified"],
      [COMPLIANCE_KEYS.jurisdiction, "US"],
      [COMPLIANCE_KEYS.accreditationExpiry, EXPIRY_DAY],
      [COMPLIANCE_KEYS.lockupUntil, "2026-01-01"],
      ["mandate.max-price", a.maxPrice],
      ["mandate.max-exposure", a.maxExposure],
    ];
    const calls = texts.map(([k, v]) => encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: [node, k, v] }));
    const hash = await wallet.writeContract({ address: resolver, abi: permissionedResolverAbi, functionName: "multicall", args: [calls], chain: sepolia, account: issuer });
    await confirmTransaction(publicClient, hash, `set records on ${a.label}`);
    console.log(`records set, tx ${hash}`);
  }

  // Publish: compliance first (the agent must be authorised), mandate second. Both are permissionless.
  for (const a of AGENTS) {
    for (const [name, address, abi] of [["compliance", complianceBeacon, beaconAbi() as never], ["mandate", mandateBeacon, mandateBeaconAbi as never]] as const) {
      const fee = (await publicClient.readContract({ address, abi, functionName: "quote", args: [a.label] })) as bigint;
      const value = fee + fee / 5n;
      const hash = await wallet.writeContract({ address, abi, functionName: "publish", args: [a.label], value, chain: sepolia, account: issuer });
      const r = await confirmTransaction(publicClient, hash, `${name} publish ${a.label}`);
      console.log(`${name} published for ${a.label}: fee ${fee} wei, tx ${hash}, block ${r.blockNumber}, at ${new Date().toISOString()}`);
    }
  }
  void labelhash;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
