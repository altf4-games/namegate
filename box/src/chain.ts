import { createWalletClient, decodeErrorResult, http, type Abi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet, publicClient } from "../../hedera/src/client.js";
import { normalizePrivateKey } from "../../shared/src/normalizePrivateKey.js";
import { MIRROR_NODE_TESTNET } from "./constants.js";
import { withGasPriceRetry } from "./gasRetry.js";
import { trustAbi } from "./trust.js";

export { publicClient };

/** A wallet from a named environment variable. The key is never printed. */
export function walletFromEnv(name: string) {
  const raw = process.env[name];
  if (!raw) throw new Error(`Missing ${name}. Export it in the shell; never paste a key into chat or a file.`);
  const account = privateKeyToAccount(normalizePrivateKey(raw, name));
  return { account, client: createWalletClient({ account, chain: hederaTestnet, transport: http() }) };
}

export interface Outcome {
  label: string;
  hash: `0x${string}`;
  status: "success" | "reverted";
  gasUsed: bigint;
  /** Decoded custom error (reverted transactions only), read back from the mirror node. */
  revert?: string;
}

/**
 * Sends a transaction with an explicit gas limit (so a failing call is mined and shows its revert, instead of
 * being refused by gas estimation) and reports what the chain recorded. Never throws on a revert.
 */
export async function report(label: string, send: () => Promise<`0x${string}`>, abi: Abi = trustAbi): Promise<Outcome> {
  const hash = await withGasPriceRetry(send);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  const outcome: Outcome = { label, hash, status: receipt.status, gasUsed: receipt.gasUsed };
  if (receipt.status !== "success") outcome.revert = await revertReason(hash, abi);
  console.log(`${outcome.status === "success" ? "OK      " : "REVERTED"} ${label}  gas ${outcome.gasUsed}${outcome.revert ? `  → ${outcome.revert}` : ""}\n         tx ${hash}`);
  return outcome;
}

/** Revert data of a mined transaction, from the mirror node (its record lags the RPC receipt by a few seconds). */
async function revertReason(hash: `0x${string}`, abi: Abi): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const res = await fetch(`${MIRROR_NODE_TESTNET}/contracts/results/${hash}`);
    if (res.ok) {
      const body = (await res.json()) as { error_message?: string | null; result?: string };
      const data = body.error_message as `0x${string}` | null | undefined;
      if (data && data.startsWith("0x")) {
        try {
          const decoded = decodeErrorResult({ abi, data });
          return `${decoded.errorName}(${(decoded.args ?? []).join(", ")})`;
        } catch {
          return `unrecognised revert data ${data}`;
        }
      }
      return body.result ?? "reverted, no data";
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return "revert reason not available from the mirror node";
}

/**
 * Raw revert data of a mined, reverted transaction from the mirror node, for callers that need to decode nested
 * errors themselves (the CCA wraps a validation hook's error inside ValidationHookCallFailed). Null when the mirror
 * node has no data for it.
 */
export async function mirrorRevertData(hash: `0x${string}`): Promise<`0x${string}` | null> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const res = await fetch(`${MIRROR_NODE_TESTNET}/contracts/results/${hash}`);
    if (res.ok) {
      const body = (await res.json()) as { error_message?: string | null };
      const data = body.error_message;
      return data && data.startsWith("0x") ? (data as `0x${string}`) : null;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return null;
}
