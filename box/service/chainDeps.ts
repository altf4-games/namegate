import { createPublicClient, createWalletClient, defineChain, http, parseAbi, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { withGasPriceRetry } from "../src/gasRetry.js";
import type { BatchChain } from "./batch.js";

const abi = parseAbi([
  "function nextNonce(bytes32 ekHash) view returns (uint256)",
  "function batchMessage(bytes32 ekHash, uint256 nonce, bytes32 root, uint256 total) view returns (bytes)",
  "function settleBatch(bytes32 root, uint256 total, bytes signature) returns (uint256 credited)",
]);

export function hederaChain(rpcUrl: string) {
  return defineChain({
    id: 296,
    name: "Hedera Testnet",
    nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

/** The chain side of the batch job: reads the chip's nonce from TpmTrust, submits through the servicer from the box's own account. */
export function realBatchChain(o: { rpcUrl: string; trust: Hex; servicer: Hex; ekHash: Hex; privateKey: Hex }): BatchChain {
  const chain = hederaChain(o.rpcUrl);
  const pub = createPublicClient({ chain, transport: http() });
  const account = privateKeyToAccount(o.privateKey);
  const wallet = createWalletClient({ account, chain, transport: http() });
  return {
    submitterBalanceWei: () => pub.getBalance({ address: account.address }),
    nextNonce: () => pub.readContract({ address: o.trust, abi, functionName: "nextNonce", args: [o.ekHash] }),
    batchMessage: (nonce, root, total) => pub.readContract({ address: o.trust, abi, functionName: "batchMessage", args: [o.ekHash, nonce, root, total] }),
    async submit(root, total, signature) {
      const hash = await withGasPriceRetry(() =>
        wallet.writeContract({ address: o.servicer, abi, functionName: "settleBatch", args: [root, total, signature], account, chain, gas: 900_000n }),
      );
      const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
      return { txHash: hash, ok: receipt.status === "success" };
    },
  };
}
