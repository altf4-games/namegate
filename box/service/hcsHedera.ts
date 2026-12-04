import { AccountId, Client, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction, TopicId } from "@hashgraph/sdk";
import type { HcsSink } from "./hcs.js";

/** The Hedera account id for an EVM address, from the mirror node (the account exists once it has been funded). */
export async function accountIdForEvmAddress(mirrorOrigin: string, evmAddress: string): Promise<string> {
  const res = await fetch(`${mirrorOrigin}/api/v1/accounts/${evmAddress}`);
  if (!res.ok) throw new Error(`mirror node has no account for ${evmAddress} (${res.status})`);
  return ((await res.json()) as { account: string }).account;
}

export function hederaClient(o: { network: "testnet" | "mainnet"; accountId: string; privateKeyHex: string }): Client {
  const client = o.network === "mainnet" ? Client.forMainnet() : Client.forTestnet();
  client.setOperator(AccountId.fromString(o.accountId), PrivateKey.fromStringECDSA(o.privateKeyHex.replace(/^0x/, "")));
  return client;
}

/** Creates the ledger topic. Only the box's key may submit to it, so every message on it came from the box. */
export async function createLedgerTopic(client: Client, privateKeyHex: string, memo: string): Promise<string> {
  const key = PrivateKey.fromStringECDSA(privateKeyHex.replace(/^0x/, ""));
  const tx = await new TopicCreateTransaction().setTopicMemo(memo).setSubmitKey(key.publicKey).execute(client);
  const receipt = await tx.getReceipt(client);
  if (!receipt.topicId) throw new Error("topic creation returned no topic id");
  return receipt.topicId.toString();
}

export function hederaSink(client: Client, topicId: string): HcsSink {
  return {
    async submit(message) {
      const tx = await new TopicMessageSubmitTransaction().setTopicId(TopicId.fromString(topicId)).setMessage(message).execute(client);
      const receipt = await tx.getReceipt(client);
      return { sequence: receipt.topicSequenceNumber?.toString() ?? "?" };
    },
  };
}
