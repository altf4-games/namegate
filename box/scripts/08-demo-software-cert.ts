// Beat (a): a software key with no Nuvoton certificate is rejected at step 1.
// Builds an endorsement-key-shaped certificate (RSA-2048, ecdsa-with-SHA256) signed by a throwaway software CA and
// submits it to the contract on chain twice: once claiming Nuvoton's root signed it, once naming the throwaway root.
// Run: npm run box:demo-software-cert

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getIssuerAccount, getWalletClient } from "../../hedera/src/client.js";
import { report } from "../src/chain.js";
import { NUVOTON_ROOT_CA_2110, trustAddress } from "../src/constants.js";
import { trustAbi } from "../src/trust.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("openssl", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "software-ek-"));
  try {
    sh(dir, "ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "ca.key");
    sh(dir, "req", "-new", "-x509", "-key", "ca.key", "-sha256", "-subj", "/CN=Software TPM Root", "-days", "30", "-out", "ca.pem");
    sh(dir, "genrsa", "-out", "ek.key", "2048");
    sh(dir, "req", "-new", "-key", "ek.key", "-subj", "/CN=Software EK", "-out", "ek.csr");
    sh(dir, "x509", "-req", "-in", "ek.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-sha256", "-days", "30", "-out", "ek.pem");
    sh(dir, "x509", "-in", "ek.pem", "-outform", "DER", "-out", "ek.der");
    const cert = readFileSync(join(dir, "ek.der"));
    const pubDer = sh(dir, "ec", "-in", "ca.key", "-pubout", "-outform", "DER");
    const point = pubDer.subarray(pubDer.length - 65);
    const softX = `0x${point.subarray(1, 33).toString("hex")}` as const;
    const softY = `0x${point.subarray(33, 65).toString("hex")}` as const;
    console.log(`software EK certificate: ${cert.length} bytes, signed by a throwaway software CA\n`);

    const address = trustAddress();
    const wallet = getWalletClient();
    const account = getIssuerAccount();
    const call = (label: string, x: `0x${string}`, y: `0x${string}`) =>
      report(label, () => wallet.writeContract({ address, abi: trustAbi, functionName: "verifyEk", account, chain: undefined, gas: 2_000_000n, args: [`0x${cert.toString("hex")}`, x, y] }));

    const claimsNuvoton = await call("verifyEk(software certificate, claiming Nuvoton's root)", NUVOTON_ROOT_CA_2110.x, NUVOTON_ROOT_CA_2110.y);
    const ownRoot = await call("verifyEk(software certificate, naming its own root)", softX, softY);
    if (claimsNuvoton.status === "success" || ownRoot.status === "success") throw new Error("a software certificate was accepted");
    console.log("\nBoth rejected on chain.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
