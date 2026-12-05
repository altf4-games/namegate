// Verifies a Foundry-built contract on Sourcify's v2 API, which is where HashScan reads verified source from.
// The Hardhat counterpart for NameGate's own contracts is scripts/verify-sourcify.mjs; this one takes Forge's
// standard JSON input, so the source and settings submitted are exactly what `forge build` compiles here.
//
// Run: node --import tsx box/scripts/51-verify-sourcify.ts <chainId> <address> <path/To/File.sol:ContractName> [creationTxHash]
// FORGE_ROOT=<dir> builds with another Foundry project's own settings (Uniswap's CCA repo for its factory and
// auction, which were built that way); the identifier is then relative to that directory.
// BUILD_INFO=<file> submits the exact input of one compile job from `forge build --build-info` instead. Needed for
// via-IR builds: the bytecode depends on every file in the job (Sourcify's "extra_file_input_bug"), and Forge's
// --show-standard-json-input lists only the contract's own imports.
// Prints the final Sourcify status. A contract whose current source no longer matches the deployed bytecode
// ends with no match, and the script says so instead of claiming success.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const SOURCIFY = "https://sourcify.dev/server";
const FORGE = { cwd: process.env.FORGE_ROOT ?? process.cwd(), encoding: "utf8" as const, maxBuffer: 64 << 20 };
const HEADERS = { "Content-Type": "application/json", "User-Agent": "box-bond-verify/1" };

async function main() {
  const [chainId, address, identifier, creationTransactionHash] = process.argv.slice(2);
  if (!chainId || !address || !identifier?.includes(":")) {
    console.error("usage: 51-verify-sourcify.ts <chainId> <address> <path/To/File.sol:ContractName> [creationTxHash]");
    process.exit(1);
  }

  const before = await (await fetch(`${SOURCIFY}/v2/contract/${chainId}/${address}`, { headers: HEADERS })).json();
  if (before.match) {
    console.log(`${identifier} at ${address} on ${chainId}: already ${before.match}`);
    return;
  }

  let stdJson: any, version: string;
  if (process.env.BUILD_INFO) {
    const info = JSON.parse(readFileSync(process.env.BUILD_INFO, "utf8"));
    stdJson = info.input;
    version = info.solcVersion ?? info.solcLongVersion;
  } else {
    stdJson = JSON.parse(execFileSync("forge", ["verify-contract", "--show-standard-json-input", address, identifier], FORGE));
    version = JSON.parse(execFileSync("forge", ["config", "--json"], FORGE)).solc as string;
  }
  // Sourcify wants the long form (0.8.26+commit.8a97fa7a); Forge reports the short one.
  const list = await (await fetch("https://binaries.soliditylang.org/bin/list.json")).json();
  const compilerVersion = (list.releases[version.split("+")[0]] as string).replace(/^soljson-v|\.js$/g, "");

  const res = await fetch(`${SOURCIFY}/v2/verify/${chainId}/${address}`, {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ stdJsonInput: stdJson, compilerVersion, contractIdentifier: identifier, ...(creationTransactionHash ? { creationTransactionHash } : {}) }),
  });
  const sub = await res.json();
  if (!res.ok || !sub.verificationId) throw new Error(`submission refused (HTTP ${res.status}): ${JSON.stringify(sub)}`);

  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const st = await (await fetch(`${SOURCIFY}/v2/verify/${sub.verificationId}`, { headers: HEADERS })).json();
    if (!st.isJobCompleted) continue;
    if (st.contract?.match) {
      console.log(`${identifier} at ${address} on ${chainId}: ${st.contract.match} (creation ${st.contract.creationMatch}, runtime ${st.contract.runtimeMatch})`);
      return;
    }
    throw new Error(`${identifier} at ${address}: no match. ${JSON.stringify(st.error ?? st)}`);
  }
  throw new Error(`${identifier} at ${address}: still pending after 2 minutes, job ${sub.verificationId}`);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
