// The lender side of the chip proof. A challenger is independent of the box: it reads the EK's public modulus
// from what the contract verified on chain (not from the box), builds a credential bound to the receipt key's
// TPM name, and posts it with a commitment to the secret. It never needs a TPM.

import { keccak256, type Hex, type WalletClient, type Account } from "viem";
import { randomBytes } from "node:crypto";
import { makeCredential, nameOf, type SeedMaterial } from "./credential.js";
import { readEvents } from "./logs.js";
import { report } from "./chain.js";
import { trustAbi } from "./trust.js";

export interface PostedChallenge {
  id: bigint;
  ekHash: Hex;
  name: Buffer;
  secret: Buffer;
  material: SeedMaterial;
  credential: Buffer;
  txHash: Hex;
}

export async function ekModulusFromChain(address: `0x${string}`, ekHash: Hex): Promise<Buffer> {
  const [verified] = await readEvents(address, "EkVerified", ekHash);
  if (!verified || verified.eventName !== "EkVerified") throw new Error(`no EkVerified event for ${ekHash}: the contract has not verified this chip`);
  return Buffer.from(verified.args.modulus.slice(2), "hex");
}

export async function postChallenge(p: {
  address: `0x${string}`;
  client: WalletClient;
  account: Account;
  ekHash: Hex;
  receiptPublicArea: Buffer;
}): Promise<PostedChallenge> {
  const ekModulus = await ekModulusFromChain(p.address, p.ekHash);
  const name = nameOf(p.receiptPublicArea);
  const secret = randomBytes(32);
  const { file, material } = makeCredential({ ekModulus, name, secret });
  const outcome = await report("challenge(EK, receipt-key name, commit, credential)", () =>
    p.client.writeContract({
      address: p.address, abi: trustAbi, functionName: "challenge", account: p.account, chain: undefined, gas: 800_000n,
      args: [p.ekHash, keccak256(`0x${name.toString("hex")}` as Hex), keccak256(`0x${secret.toString("hex")}` as Hex), `0x${file.toString("hex")}`],
    }),
  );
  if (outcome.status !== "success") throw new Error("challenge reverted");
  // The mirror node's log records carry Hedera's own transaction hash, not the Ethereum one, so find the event by
  // its commitment (the challenger knows the hash of its own secret).
  const commit = keccak256(`0x${secret.toString("hex")}` as Hex);
  const events = await readEvents(p.address, "Challenged");
  const mine = events.find((e) => e.eventName === "Challenged" && e.args.commit === commit && e.args.challenger.toLowerCase() === p.account.address.toLowerCase());
  if (!mine || mine.eventName !== "Challenged") throw new Error("the Challenged event is not on chain");
  return { id: mine.args.id, ekHash: p.ekHash, name, secret, material, credential: file, txHash: outcome.hash };
}
