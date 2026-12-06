// Checks the Continuity claim against git and the Hedera mirror node instead of against prose. Read-only: it writes nothing,
// signs nothing and needs no key.
//
//   npm run box:check-continuity            git and the mirror node
//   npm run box:check-continuity -- --offline   git only (the on-chain rows are skipped and said to be skipped)
//
// The `pre-agentic-markets` tag is the line: NameGate v1 as it stood before this work. The contracts and topics are read
// from the README's own links, so a contract added to the README is checked without touching this script. Exit code 1 if
// any check fails.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MIRROR_NODE_ORIGIN } from "../src/constants.js";
import {
  EVENT_END_S,
  EVENT_START_S,
  checkCommits,
  checkEntities,
  checkPaths,
  createdAtS,
  hederaRefs,
  istMinute,
  parseNameStatus,
  type Check,
} from "../src/continuity.js";

const TAG = "pre-agentic-markets";
const root = fileURLToPath(new URL("../../", import.meta.url));
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const offline = process.argv.includes("--offline");

const checks: Check[] = [];

try {
  git("rev-parse", "--verify", `${TAG}^{commit}`);
} catch {
  console.error(`The tag ${TAG} does not exist in this checkout, so there is no line to measure from.`);
  process.exit(1);
}

const tagS = Number(git("log", "-1", "--format=%ct", TAG).trim());
console.log(`Line: tag ${TAG}, committed ${istMinute(tagS)}`);
console.log(`Event window (informational): ${istMinute(EVENT_START_S)} to ${istMinute(EVENT_END_S)}\n`);

const commits = git("log", "--format=%H %at", `${TAG}..HEAD`)
  .split("\n")
  .filter(Boolean)
  .map((l) => {
    const [hash, t] = l.split(" ");
    return { hash, timeS: Number(t) };
  });
checks.push(...checkCommits(commits, EVENT_START_S, EVENT_END_S));

const tagBoxFiles = git("ls-tree", "-r", "--name-only", TAG, "--", "box").split("\n").filter(Boolean);
checks.push(...checkPaths(tagBoxFiles, parseNameStatus(git("diff", "--name-status", TAG, "HEAD"))));

const refs = hederaRefs(readFileSync(`${root}README.md`, "utf8"));
if (offline) {
  checks.push({ name: "on-chain creation times", status: "info", detail: `skipped (--offline); the README names ${refs.length} contracts and topics` });
} else {
  const created = new Map<string, number>();
  for (const ref of refs) {
    try {
      created.set(ref.id, await createdAtS(fetch as never, MIRROR_NODE_ORIGIN, ref));
    } catch (e) {
      console.error(`could not date ${ref.kind} ${ref.id}: ${(e as Error).message}`);
    }
  }
  checks.push(...checkEntities(refs, created, tagS, EVENT_START_S));
}

const mark = { pass: "PASS", fail: "FAIL", info: "INFO" } as const;
for (const c of checks) console.log(`${mark[c.status]}  ${c.name}\n      ${c.detail}`);

const failed = checks.filter((c) => c.status === "fail").length;
console.log(`\n${checks.filter((c) => c.status === "pass").length} passed, ${failed} failed, ${checks.filter((c) => c.status === "info").length} informational`);
process.exit(failed > 0 ? 1 : 0);
