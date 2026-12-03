// Lender side: challenge a chip. Reads the EK from what the contract verified, builds a credential for the receipt
// key's TPM name, posts it. Needs no TPM. Writes the state it must keep (secret, seed material) to a file.
// Run: BOX_CHALLENGER_KEY=… npm run box:challenge -- <receipt-public-area.hex> <state-out.json> [ek-certificate.hex]

import { readFileSync, writeFileSync } from "node:fs";
import { postChallenge } from "../src/challenger.js";
import { publicClient, walletFromEnv } from "../src/chain.js";
import { trustAddress } from "../src/constants.js";
import { encodeMaterial } from "../src/credential.js";
import { ekHashOf, ekModulusFromCert } from "../src/ek.js";

async function main() {
  const [areaFile, stateOut, certFile = new URL("../test/data/ek.hex", import.meta.url).pathname] = process.argv.slice(2);
  if (!areaFile || !stateOut) throw new Error("usage: 03-challenge <receipt-public-area.hex> <state-out.json> [ek-certificate.hex]");
  const { account, client } = walletFromEnv("BOX_CHALLENGER_KEY");
  const ekHash = ekHashOf(ekModulusFromCert(Buffer.from(readFileSync(certFile, "utf8").trim(), "hex")));
  const posted = await postChallenge({
    address: trustAddress(), client, account, reader: publicClient, ekHash,
    receiptPublicArea: Buffer.from(readFileSync(areaFile, "utf8").trim(), "hex"),
  });
  writeFileSync(stateOut, JSON.stringify({
    id: posted.id.toString(), ekHash: posted.ekHash, nameHex: posted.name.toString("hex"),
    secretHex: posted.secret.toString("hex"), materialHex: encodeMaterial(posted.material).toString("hex"), txHash: posted.txHash,
  }, null, 1));
  console.log(`\nchallenge ${posted.id} posted by ${account.address}; state written to ${stateOut}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
