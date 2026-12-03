// Node's built-in test runner. Run with: npm run test:unit
//
// Regression: the first live run of the responder revealed a 110-byte "secret" because tpm2_activatecredential
// prints a `certinfodata:` line to stdout that the remote wrapper let through. The contract rejected it (BadCommit).
// The wrapper must emit only the secret bytes, so these tests run the real wrapper commands with stand-in tools
// that behave like the TPM tools do (noisy stdout, secret in the output file).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { remoteActivate, remoteSign, withKeyDir } from "../src/host.js";

function toolDir(activateBody: string, signBody: string) {
  const home = mkdtempSync(join(tmpdir(), "box-host-"));
  execFileSync("mkdir", ["-p", join(home, "box-tools")]);
  writeFileSync(join(home, "box-tools", "tpm-activate.sh"), activateBody);
  writeFileSync(join(home, "box-tools", "tpm-sign.sh"), signBody);
  chmodSync(join(home, "box-tools", "tpm-activate.sh"), 0o755);
  return home;
}
const run = (home: string, script: string, input: Buffer) =>
  execFileSync("sh", ["-c", script.replaceAll("~/", `${home}/`)], { input, maxBuffer: 1 << 20, stdio: ["pipe", "pipe", "pipe"] });

test("the activation wrapper prints only the secret, not the tool's own stdout", () => {
  const home = toolDir(
    `#!/bin/sh\necho "certinfodata:74797065"\nprintf 'exactly-the-secret' > "$2"\n`,
    `#!/bin/sh\nprintf 'sig' > "$2"\n`,
  );
  assert.equal(run(home, remoteActivate, Buffer.from("credential")).toString(), "exactly-the-secret");
});

test("the signing wrapper prints only the signature", () => {
  const home = toolDir(`#!/bin/sh\n`, `#!/bin/sh\necho "noise"\nprintf 'SIGBYTES' > "$2"\n`);
  assert.equal(run(home, remoteSign, Buffer.from("message")).toString(), "SIGBYTES");
});

test("a refused activation exits non-zero and leaves the chip's error line on stderr", () => {
  const home = toolDir(`#!/bin/sh\necho "ERROR: Esys_ActivateCredential(0x1DF) - tpm:parameter(1):integrity check failed" >&2\nexit 1\n`, `#!/bin/sh\n`);
  assert.throws(
    () => run(home, remoteActivate, Buffer.from("credential")),
    (e: { stderr: Buffer; status: number }) => e.status === 1 && e.stderr.toString().includes("integrity check failed"),
  );
});

test("a key directory is exported to the remote tools, and only plain path characters are allowed", () => {
  assert.equal(withKeyDir("run", undefined), "run");
  assert.equal(withKeyDir("run", "~/work/key2"), "export KEY_DIR=~/work/key2; run");
  for (const bad of ["a b", "a;rm -rf /", "$(id)", "a'b", "a\nb"]) assert.throws(() => withKeyDir("run", bad), bad);
});
