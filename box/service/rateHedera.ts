import { createPublicClient, http, parseAbi } from "viem";
import type { RateSource } from "./pricing.js";
import { hederaChain } from "./chainDeps.js";

const EXCHANGE_RATE_PRECOMPILE = "0x0000000000000000000000000000000000000168" as const;
const abi = parseAbi(["function tinycentsToTinybars(uint256 tinycents) returns (uint256)"]);

/** The Hedera exchange-rate system contract, read with eth_call. */
export function hederaRateSource(rpcUrl: string): RateSource {
  const client = createPublicClient({ chain: hederaChain(rpcUrl), transport: http() });
  return {
    async tinycentsToTinybars(tinycents) {
      const r = await client.simulateContract({ address: EXCHANGE_RATE_PRECOMPILE, abi, functionName: "tinycentsToTinybars", args: [tinycents] });
      return r.result;
    },
  };
}
