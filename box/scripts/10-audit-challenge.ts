// Anyone: re-run the challenger's encryption from chain data only and confirm the credential that was posted is
// byte for byte what MakeCredential produces for the verified EK, the receipt key's name and the revealed secret.
// Run: npm run box:audit -- <challenge-id>

import { auditCredential, decodeMaterial, nameOf } from "../src/credential.js";
import { trustAddress } from "../src/constants.js";
import { ekModulusFromChain } from "../src/challenger.js";
import { readEvents } from "../src/logs.js";

async function main() {
  const idArg = process.argv[2];
  if (!idArg) throw new Error("usage: 10-audit-challenge <challenge-id>");
  const id = BigInt(idArg);
  const address = trustAddress();
  const [challenged] = await readEvents(address, "Challenged", id);
  const [bound] = await readEvents(address, "Bound", id);
  const [seed] = await readEvents(address, "SeedRevealed", id);
  if (challenged?.eventName !== "Challenged") throw new Error("no Challenged event");
  if (bound?.eventName !== "Bound") throw new Error("the secret has not been revealed (no Bound event)");
  if (seed?.eventName !== "SeedRevealed") throw new Error("the challenger has not revealed the seed material (no SeedRevealed event)");

  const ekModulus = await ekModulusFromChain(address, challenged.args.ekHash);
  const name = nameOf(Buffer.from(bound.args.publicArea.slice(2), "hex"));
  const ok = auditCredential({
    file: Buffer.from(challenged.args.credential.slice(2), "hex"),
    ekModulus,
    name,
    secret: Buffer.from(bound.args.secret.slice(2), "hex"),
    material: decodeMaterial(Buffer.from(seed.args.seed.slice(2), "hex")),
  });
  console.log(`challenge ${id}: credential ${ok ? "MATCHES" : "DOES NOT MATCH"} a MakeCredential for EK ${challenged.args.ekHash} and key name ${name.toString("hex")}`);
  if (!ok) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
