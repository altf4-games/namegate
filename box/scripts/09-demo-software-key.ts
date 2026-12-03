// Beat (b): a software key that presents the REAL chip's public EK certificate cannot be bound.
// The attacker holds a software RSA key and a public area forged to pass every attribute check (fixedTPM, fixedParent,
// sensitiveDataOrigin, sign: attributes are self-declared). An honest challenger encrypts a credential to the real EK
// for that key's name. Nobody without the chip can open it: the real chip refuses (that key is not inside it), a
// guessed secret reverts, and a pledge signed with the software key reverts because nothing is bound.
// Run: BOX_CHALLENGER_KEY=… npm run box:demo-software-key [-- <ek-certificate.hex>]

import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { postChallenge } from "../src/challenger.js";
import { publicClient, report, walletFromEnv } from "../src/chain.js";
import { trustAddress } from "../src/constants.js";
import { ekHashOf, ekModulusFromCert } from "../src/ek.js";
import { activateOnTpm } from "../src/host.js";
import { trustAbi } from "../src/trust.js";

/** A TPMT_PUBLIC for an RSA-2048 RSASSA/SHA-256 key with fixedTPM|fixedParent|sensitiveDataOrigin|userWithAuth|sign. */
function forgedPublicArea(modulus: Buffer): Buffer {
  return Buffer.concat([Buffer.from("0001000b000400720000" + "0010" + "0014" + "000b" + "0800" + "00000000" + "0100", "hex"), modulus]);
}

async function main() {
  const certFile = process.argv[2] ?? new URL("../test/data/ek.hex", import.meta.url).pathname;
  const ekHash = ekHashOf(ekModulusFromCert(Buffer.from(readFileSync(certFile, "utf8").trim(), "hex")));
  const address = trustAddress();

  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicExponent: 65537 });
  const area = forgedPublicArea(Buffer.from(publicKey.export({ format: "jwk" }).n!, "base64url"));
  console.log(`software key public area: ${area.length} bytes, attributes forged to look like a TPM key\n`);

  const { account, client } = walletFromEnv("BOX_CHALLENGER_KEY");
  const posted = await postChallenge({ address, client, account, reader: publicClient, ekHash, receiptPublicArea: area });

  const real = activateOnTpm(posted.credential);
  console.log("real chip asked to activate it: " + ("refused" in real ? `REFUSED (${real.refused})` : "RELEASED A SECRET (unexpected)"));
  if (!("refused" in real)) throw new Error("the real chip released a secret for a key it does not hold");

  const wallet = getWalletClient();
  const operator = getIssuerAccount();
  const guess = await report("reveal(guessed secret, forged public area)", () =>
    wallet.writeContract({ address, abi: trustAbi, functionName: "reveal", account: operator, chain: undefined, gas: 1_200_000n, args: [posted.id, `0x${randomBytes(32).toString("hex")}`, `0x${area.toString("hex")}`] }),
  );

  const bond = operator.address;
  const message = await publicClient.readContract({ address, abi: trustAbi, functionName: "pledgeMessage", args: [ekHash, bond] });
  const signature = createSign("sha256").update(Buffer.from(message.slice(2), "hex")).sign(privateKey);
  const pledge = await report("pledge(signed by the software key)", () =>
    wallet.writeContract({ address, abi: trustAbi, functionName: "pledge", account: operator, chain: undefined, gas: 800_000n, args: [ekHash, bond, `0x${signature.toString("hex")}`] }),
  );

  const challenge = await publicClient.readContract({ address, abi: trustAbi, functionName: "challenges", args: [posted.id] });
  const modulus = await publicClient.readContract({ address, abi: trustAbi, functionName: "receiptModulus", args: [ekHash] });
  const pledgedTo = await publicClient.readContract({ address, abi: trustAbi, functionName: "pledgedTo", args: [ekHash] });
  console.log(`\nread back: challenge ${posted.id} revealed = ${challenge[4]}, receiptModulus bytes = ${(modulus.length - 2) / 2}, pledgedTo = ${pledgedTo}`);
  if (guess.status === "success" || pledge.status === "success" || challenge[4] || modulus !== "0x") throw new Error("the software key got bound or pledged");
  console.log("The software key was never bound, and could not pledge.");
}

main().catch((e) => { console.error(e); process.exit(1); });
