// Moves write access to each agent's mandate records from the issuer to the agent's human, and proves it.
//
// Before: the issuer held a name-wide SET_TEXT grant on lendera/lenderb.namegate.eth and wrote everything.
// After, per name (ENSv2 PermissionedResolver, EnhancedAccessControl):
//   - the issuer keeps SET_TEXT on the four compliance keys only (it is the KYC provider for them),
//   - the human holds SET_TEXT on `mandate.max-price` and `mandate.max-exposure` only,
//   - the issuer's name-wide grant is revoked.
// Then the issuer's attempt to write a mandate key is simulated and must revert, and the human writes the mandate
// and publishes it through the mandate beacon (permissionless; the human pays the CCIP fee).
//
// WHAT THIS DOES NOT REMOVE: the issuer still holds the resolver's admin roles, so it could re-grant itself a mandate
// key. That is a distinct on-chain action visible in the logs (the same "unlock" step NameGate's script 13 uses for
// compliance keys), not a silent overwrite, but it is not impossible.
//
// Env: HUMAN_A_PRIVATE_KEY, HUMAN_B_PRIVATE_KEY, MANDATE_BEACON_ADDRESS, ISSUER_*. Run: npm run box:hand-mandates

import { namehash, parseEther, decodeErrorResult } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { createWalletClient, http } from "viem";
import { publicClient, getWalletClient, getIssuerAccount } from "../../ens/src/client.js";
import { permissionedResolverAbi } from "../../ens/src/abi.js";
import { PARENT_NAME, COMPLIANCE_KEYS, RESOLVER_ROLES } from "../../ens/src/constants.js";
import { dnsEncodeName } from "../../ens/src/dnsEncode.js";
import { normalizePrivateKey } from "../../shared/src/normalizePrivateKey.js";
import { confirmTransaction } from "../../shared/src/tx.js";

const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v as `0x${string}`;
};
const MANDATE_KEYS = ["mandate.max-price", "mandate.max-exposure"] as const;
const mandateBeaconAbi = [
  { type: "function", name: "quote", stateMutability: "view", inputs: [{ name: "label", type: "string" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "publish", stateMutability: "payable", inputs: [{ name: "label", type: "string" }], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "readMandate", stateMutability: "view", inputs: [{ name: "label", type: "string" }], outputs: [{ type: "tuple", components: [
    { name: "resolver", type: "address" }, { name: "owner", type: "address" }, { name: "node", type: "bytes32" },
    { name: "maxPriceText", type: "string" }, { name: "maxExposureText", type: "string" }, { name: "maxPrice", type: "uint256" }, { name: "maxExposure", type: "uint256" }, { name: "valid", type: "bool" } ] }] },
] as const;
const ecaErrors = [{ type: "error", name: "EACUnauthorizedAccountRoles", inputs: [{ name: "resource", type: "uint256" }, { name: "neededRoles", type: "uint256" }, { name: "account", type: "address" }] }] as const;

// Same values the issuer wrote before, so the demo's economics do not change; what changes is who wrote them.
const AGENTS = [
  { label: "lendera", humanEnv: "HUMAN_A_PRIVATE_KEY", maxPrice: "30000000", maxExposure: "300000000" },
  { label: "lenderb", humanEnv: "HUMAN_B_PRIVATE_KEY", maxPrice: "20000000", maxExposure: "100000000" },
];

async function main() {
  const resolver = need("ISSUER_RESOLVER_ADDRESS");
  const beacon = need("MANDATE_BEACON_ADDRESS");
  const issuer = getIssuerAccount();
  const issuerWallet = getWalletClient();
  const write = async (label: string, fn: () => Promise<`0x${string}`>) => {
    // The Sepolia node refuses a new transaction while an earlier one from the same (7702-delegated) account is still
    // in its pool ("in-flight transaction limit reached for delegated accounts"); nothing was sent, so ask again.
    let hash: `0x${string}` | undefined;
    for (let i = 0; i < 12 && !hash; i++) {
      try {
        hash = await fn();
      } catch (e) {
        if (!/in-flight transaction limit/i.test((e as Error).message ?? "")) throw e;
        await new Promise((r) => setTimeout(r, 6000));
      }
    }
    if (!hash) throw new Error(`${label}: the node kept refusing with the in-flight limit`);
    const r = await confirmTransaction(publicClient, hash, label);
    console.log(`OK ${label}  gas ${r.gasUsed}  tx ${hash}`);
  };

  for (const a of AGENTS) {
    const human = privateKeyToAccount(normalizePrivateKey(need(a.humanEnv), a.humanEnv));
    const humanWallet = createWalletClient({ account: human, chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) });
    const name = `${a.label}.${PARENT_NAME}`;
    const dns = dnsEncodeName(name);
    const node = namehash(name);
    console.log(`\n=== ${name}, human ${human.address}`);

    if ((await publicClient.getBalance({ address: human.address })) < parseEther("0.003")) {
      await write(`fund human ${a.label}`, () => issuerWallet.sendTransaction({ account: issuer, chain: sepolia, to: human.address, value: parseEther("0.004") }));
    }
    // 1. compliance keys stay with the issuer, per key.
    for (const key of Object.values(COMPLIANCE_KEYS)) {
      await write(`issuer keeps ${key}`, () => issuerWallet.writeContract({ address: resolver, abi: permissionedResolverAbi, functionName: "authorizeTextRoles", args: [dns, key, issuer.address, true], chain: sepolia, account: issuer }));
    }
    // 2. mandate keys go to the human, per key.
    for (const key of MANDATE_KEYS) {
      await write(`human gets ${key}`, () => issuerWallet.writeContract({ address: resolver, abi: permissionedResolverAbi, functionName: "authorizeTextRoles", args: [dns, key, human.address, true], chain: sepolia, account: issuer }));
    }
    // 3. the issuer's name-wide grant goes away.
    await write(`revoke the issuer's name-wide SET_TEXT`, () => issuerWallet.writeContract({ address: resolver, abi: permissionedResolverAbi, functionName: "authorizeNameRoles", args: [dns, RESOLVER_ROLES.SET_TEXT, issuer.address, false], chain: sepolia, account: issuer }));

    // 4. the issuer can no longer write a mandate key (simulated: nothing is sent).
    for (const key of MANDATE_KEYS) {
      try {
        await publicClient.simulateContract({ address: resolver, abi: permissionedResolverAbi, functionName: "setText", args: [node, key, "1"], account: issuer });
        throw new Error(`the issuer can STILL write ${key}`);
      } catch (e) {
        const data = (e as { cause?: { data?: `0x${string}` } }).cause?.data ?? ((e as { data?: `0x${string}` }).data);
        let shown = (e as Error).message.split("\n")[0];
        try { if (data) { const d = decodeErrorResult({ abi: ecaErrors, data }); shown = `${d.errorName}(${d.args?.join(", ")})`; } } catch { /* keep the first line */ }
        if (shown.startsWith("the issuer can STILL")) throw e;
        console.log(`issuer write of ${key} refused: ${shown}`);
      }
    }
    // ...but still can write a compliance key.
    await publicClient.simulateContract({ address: resolver, abi: permissionedResolverAbi, functionName: "setText", args: [node, COMPLIANCE_KEYS.kyc, "verified"], account: issuer });
    console.log(`issuer may still write ${COMPLIANCE_KEYS.kyc}: simulation passes`);

    // 5. the human writes the mandate, from the human's own key.
    for (const [key, value] of [[MANDATE_KEYS[0], a.maxPrice], [MANDATE_KEYS[1], a.maxExposure]] as const) {
      await write(`human writes ${key}=${value}`, () => humanWallet.writeContract({ address: resolver, abi: permissionedResolverAbi, functionName: "setText", args: [node, key, value], chain: sepolia, account: human }));
    }
    const rec = await publicClient.readContract({ address: beacon, abi: mandateBeaconAbi, functionName: "readMandate", args: [a.label] });
    console.log(`beacon reads: valid=${rec.valid} owner=${rec.owner} maxPrice=${rec.maxPrice} maxExposure=${rec.maxExposure}`);
    if (!rec.valid) throw new Error("beacon does not read a valid mandate");

    // 6. the human publishes (permissionless, the human pays the CCIP fee).
    const fee = await publicClient.readContract({ address: beacon, abi: mandateBeaconAbi, functionName: "quote", args: [a.label] });
    await write(`human publishes the mandate (fee ${fee} wei)`, () => humanWallet.writeContract({ address: beacon, abi: mandateBeaconAbi, functionName: "publish", args: [a.label], value: fee + fee / 5n, chain: sepolia, account: human }));
    console.log(`published at ${new Date().toISOString()}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
