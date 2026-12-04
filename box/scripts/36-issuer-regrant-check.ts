// Shows what the issuer can still do about a mandate key after the hand-over: re-grant itself the key (a distinct,
// logged on-chain action, because it still holds the resolver's admin roles), after which a write would pass; then
// revoke it again. Only simulations are used for the writes, so no mandate value changes.
// Run: npm run box:regrant-check -- lendera

import { namehash, decodeErrorResult } from "viem";
import { sepolia } from "viem/chains";
import { publicClient, getWalletClient, getIssuerAccount } from "../../ens/src/client.js";
import { permissionedResolverAbi } from "../../ens/src/abi.js";
import { PARENT_NAME } from "../../ens/src/constants.js";
import { dnsEncodeName } from "../../ens/src/dnsEncode.js";
import { confirmTransaction } from "../../shared/src/tx.js";

const KEY = "mandate.max-price";
const eca = [{ type: "error", name: "EACUnauthorizedAccountRoles", inputs: [{ name: "resource", type: "uint256" }, { name: "neededRoles", type: "uint256" }, { name: "account", type: "address" }] }] as const;

async function main() {
  const label = process.argv[2] ?? "lendera";
  const resolver = process.env.ISSUER_RESOLVER_ADDRESS as `0x${string}`;
  const issuer = getIssuerAccount();
  const wallet = getWalletClient();
  const name = `${label}.${PARENT_NAME}`;
  const node = namehash(name);
  const dns = dnsEncodeName(name);
  const current = await publicClient.readContract({ address: resolver, abi: permissionedResolverAbi, functionName: "text", args: [node, KEY] });

  const canWrite = async () => {
    try {
      await publicClient.simulateContract({ address: resolver, abi: permissionedResolverAbi, functionName: "setText", args: [node, KEY, current], account: issuer });
      return "simulation passes";
    } catch (e) {
      const data = (e as { cause?: { cause?: { data?: `0x${string}` } } }).cause?.cause?.data ?? (e as { cause?: { data?: `0x${string}` } }).cause?.data;
      try { if (data) { const d = decodeErrorResult({ abi: eca, data }); return `refused: ${d.errorName}(${d.args?.join(", ")})`; } } catch { /* fall through */ }
      return "refused";
    }
  };
  const act = async (what: string, grant: boolean) => {
    for (let i = 0; i < 12; i++) {
      try {
        const hash = await wallet.writeContract({ address: resolver, abi: permissionedResolverAbi, functionName: "authorizeTextRoles", args: [dns, KEY, issuer.address, grant], chain: sepolia, account: issuer });
        await confirmTransaction(publicClient, hash, what);
        console.log(`OK ${what}  tx ${hash}`);
        return;
      } catch (e) {
        if (!/in-flight transaction limit/i.test((e as Error).message ?? "")) throw e;
        await new Promise((r) => setTimeout(r, 6000));
      }
    }
    throw new Error(`${what}: refused repeatedly`);
  };

  console.log(`${name} ${KEY} = ${current}`);
  console.log(`before:               issuer write ${await canWrite()}`);
  await act(`issuer re-grants itself ${KEY}`, true);
  console.log(`after the re-grant:   issuer write ${await canWrite()}`);
  await act(`issuer revokes it again`, false);
  console.log(`after the revoke:     issuer write ${await canWrite()}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
