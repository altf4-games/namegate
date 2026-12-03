// Runs the two TPM operations on the machine that holds the chip, over SSH. The scripts in box/tools must be
// installed there (install them to ~/box-tools). Nothing secret crosses the wire: messages and credentials in,
// a signature or a recovered challenge secret out.

import { execFileSync } from "node:child_process";

const host = () => process.env.TPM_HOST ?? "optiplex";

/** Selects which receipt key the remote tools load (TPM_KEY_DIR on the TPM host); the default is the tools' own default. */
export function withKeyDir(script: string, keyDir = process.env.TPM_KEY_DIR): string {
  if (!keyDir) return script;
  if (!/^[\w./~-]+$/.test(keyDir)) throw new Error(`TPM_KEY_DIR has characters that are not allowed: ${keyDir}`);
  return `export KEY_DIR=${keyDir}; ${script}`;
}

function remote(script: string, input: Buffer): Buffer {
  return execFileSync("ssh", [host(), withKeyDir(script)], { input, maxBuffer: 1 << 20, stdio: ["pipe", "pipe", "pipe"] });
}

export const remoteSign =
  'f=$(mktemp); cat > "$f"; if sh ~/box-tools/tpm-sign.sh "$f" "$f.sig" >/dev/null 2>&1; then cat "$f.sig"; rc=0; else rc=1; fi; rm -f "$f" "$f.sig"; exit $rc';

export const remoteActivate =
  'f=$(mktemp); cat > "$f"; if sh ~/box-tools/tpm-activate.sh "$f" "$f.out" >/dev/null 2>"$f.err"; then cat "$f.out"; rc=0; else grep -m1 "tpm:" "$f.err" >&2 || tail -n 1 "$f.err" >&2; rc=1; fi; rm -f "$f" "$f.out" "$f.err"; exit $rc';

/** TPM2_Sign with the non-exportable receipt key; returns the raw 256-byte RSASSA-PKCS1-v1_5 / SHA-256 signature. */
export function signOnTpm(message: Buffer): Buffer {
  const sig = remote(remoteSign, message);
  if (sig.length !== 256) throw new Error(`expected a 256-byte signature, got ${sig.length}`);
  return sig;
}

/** TPM2_ActivateCredential; returns the secret, or null when the chip refuses (wrong EK or a key that is not loaded in it). */
export function activateOnTpm(credentialFile: Buffer): { secret: Buffer } | { refused: string } {
  try {
    const secret = remote(remoteActivate, credentialFile);
    return { secret };
  } catch (e) {
    const stderr = (e as { stderr?: Buffer }).stderr?.toString().trim() ?? String(e);
    return { refused: stderr.split("\n").pop() ?? stderr };
  }
}
