import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Signs with the receipt key on the TPM of the machine this process runs on (the box itself), through the same
 * script the remote tools use. `keyDir` holds the key's public area and wrapped private blob; they are useless
 * without this chip.
 */
export function localTpmSigner(opts: { scriptsDir: string; keyDir: string }) {
  return async (message: Buffer): Promise<Buffer> => {
    const dir = await mkdtemp(join(tmpdir(), "tpm-sign-"));
    try {
      const msg = join(dir, "msg");
      const sig = join(dir, "sig");
      await writeFile(msg, message);
      await run("sh", [join(opts.scriptsDir, "tpm-sign.sh"), msg, sig], {
        env: { ...process.env, KEY_DIR: opts.keyDir },
        timeout: 60_000,
      });
      return await readFile(sig);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}
