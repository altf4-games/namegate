// Republishes one name's compliance record through NameGate's beacon on Sepolia. Anyone may call the beacon: it reads the
// owner from the registry and ships that name's own verdict to Hedera over CCIP (about 19 minutes), so any key with a little
// Sepolia ETH can keep a record from lapsing. This is the same call as ens/scripts/11-beacon-publish.ts, written against
// injected clients so the box can run it without the NameGate repo, and so a test can drive it.

import { parseAbi } from "viem";

/** Sent on top of the quoted fee to absorb a change between quoting and mining. The beacon refunds the remainder. */
export const FEE_BUFFER_BPS = 2000n;

export const beaconPublishAbi = parseAbi(["function quote(string label) view returns (uint256)", "function publish(string label) payable returns (bytes32)"]);

export interface PublishClients {
  publicClient: {
    readContract(a: { address: `0x${string}`; abi: unknown; functionName: string; args: unknown[] }): Promise<unknown>;
    getBalance(a: { address: `0x${string}` }): Promise<bigint>;
    simulateContract(a: { address: `0x${string}`; abi: unknown; functionName: string; args: unknown[]; account: unknown; value: bigint }): Promise<{ request: unknown }>;
    waitForTransactionReceipt(a: { hash: `0x${string}` }): Promise<{ status: string; gasUsed: bigint }>;
  };
  walletClient: { writeContract(request: unknown): Promise<`0x${string}`> };
}

export async function publishCompliance(
  c: PublishClients,
  who: { beacon: `0x${string}`; account: { address: `0x${string}` } },
  label: string,
): Promise<{ hash: `0x${string}`; value: bigint; gasUsed: bigint }> {
  const fee = (await c.publicClient.readContract({ address: who.beacon, abi: beaconPublishAbi, functionName: "quote", args: [label] })) as bigint;
  const value = fee + (fee * FEE_BUFFER_BPS) / 10_000n;
  const caller = who.account.address;
  const balance = await c.publicClient.getBalance({ address: caller });
  if (balance < value) throw new Error(`Caller has ${balance} wei but needs at least ${value}. Fund ${caller} with Sepolia ETH.`);
  // Simulate first so a revert shows up decoded here instead of as a mined failure that already cost gas. The account is the
  // local account object, not a bare address: the request then carries it, and the wallet client signs locally instead of
  // asking the node to (eth_sendTransaction is not offered by public RPCs).
  const { request } = await c.publicClient.simulateContract({ address: who.beacon, abi: beaconPublishAbi, functionName: "publish", args: [label], account: who.account, value });
  const hash = await c.walletClient.writeContract(request);
  const receipt = await c.publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`publish(${label}) reverted in ${hash}`);
  return { hash, value, gasUsed: receipt.gasUsed };
}
