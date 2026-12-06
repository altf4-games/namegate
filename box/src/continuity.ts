/**
 * What was here before the event and what is new, checked against git and the Hedera mirror node instead of against a
 * document. The Continuity track asks for a clear line between prior work and new work. This module holds the pure
 * parts (reading the README, comparing times, counting files); the script `80-check-continuity.ts` feeds it git output
 * and mirror-node answers. It reads and compares, and it writes nothing.
 *
 * The line that decides pass or fail is the `pre-agentic-markets` tag: NameGate v1 as it stood when ETHOnline ended.
 * The event window (Thu 3 Dec 2026 22:30 IST to Sun 6 Dec 22:30 IST) is shown as information beside it, because a smoke
 * test of a dependency can fall between the two, and hiding that would be worse than printing it.
 */
export const EVENT_START_S = 1_796_317_200; // Thu 3 Dec 2026, 17:00 UTC = 22:30 IST
export const EVENT_END_S = 1_796_576_400; // Sun 6 Dec 2026, 17:00 UTC = 22:30 IST

export type Status = "pass" | "fail" | "info";
export interface Check {
  name: string;
  status: Status;
  detail: string;
}

export interface HederaRef {
  kind: "contract" | "topic";
  id: string;
  /** Listed under "From NameGate v1": it should already have existed at the tag. */
  inherited: boolean;
}

const NEW_THINGS = "new on-chain things were created after the tag";
const V1_THINGS = "NameGate v1 contracts existed at the tag";
const BEFORE_WINDOW = "created before the event window opened";

/** IST, minute precision: the time zone the submission is written in. */
export const istMinute = (s: number) => `${new Date((s + 19_800) * 1000).toISOString().slice(0, 16).replace("T", " ")} IST`;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Contracts from Hashscan links and topics named as `0.0.N` on a line that says "topic", in order, each once. */
export function hederaRefs(readme: string): HederaRef[] {
  const out: HederaRef[] = [];
  const seen = new Set<string>();
  const add = (kind: HederaRef["kind"], id: string, inherited: boolean) => {
    const key = `${kind}:${id.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, id, inherited });
  };
  for (const line of readme.split("\n")) {
    const inherited = line.startsWith("From NameGate v1");
    for (const m of line.matchAll(/hashscan\.io\/testnet\/contract\/(0x[0-9a-fA-F]{40})/g)) add("contract", m[1], inherited);
    if (/topic/i.test(line)) for (const m of line.matchAll(/\b0\.0\.\d{6,}\b/g)) add("topic", m[0], inherited);
  }
  return out;
}

interface MirrorResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}
type FetchLike = (url: string) => Promise<MirrorResponse>;

/** Consensus-second at which the mirror node says the contract or topic was created. */
export async function createdAtS(fetchFn: FetchLike, mirrorOrigin: string, ref: HederaRef): Promise<number> {
  const url = `${mirrorOrigin}/api/v1/${ref.kind === "contract" ? "contracts" : "topics"}/${ref.id}`;
  const r = await fetchFn(url);
  if (!r.ok) throw new Error(`mirror node ${r.status} for ${ref.kind} ${ref.id}`);
  const created = ((await r.json()) as { created_timestamp?: string }).created_timestamp;
  if (!created) throw new Error(`mirror node gave no creation time for ${ref.kind} ${ref.id}`);
  return Number(created.split(".")[0]);
}

const ago = (s: number) => `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;

/** `created`: creation second by reference id. A reference with no entry could not be dated and fails its check. */
export function checkEntities(refs: HederaRef[], created: Map<string, number>, tagS: number, startS: number): Check[] {
  const fresh = refs.filter((r) => !r.inherited);
  const inherited = refs.filter((r) => r.inherited);
  const checks: Check[] = [];

  const lateFresh = fresh.filter((r) => !created.has(r.id) || (created.get(r.id) as number) <= tagS);
  checks.push({
    name: NEW_THINGS,
    status: fresh.length > 0 && lateFresh.length === 0 ? "pass" : "fail",
    detail:
      fresh.length === 0
        ? "the README names none"
        : lateFresh.length === 0
          ? `${plural(fresh.length, "contract or topic", "contracts and topics")}, all created after ${istMinute(tagS)}`
          : `not after the tag, or not found on the mirror node: ${lateFresh.map((r) => r.id).join(", ")}`,
  });

  const badOld = inherited.filter((r) => !created.has(r.id) || (created.get(r.id) as number) > tagS);
  checks.push({
    name: V1_THINGS,
    status: inherited.length > 0 && badOld.length === 0 ? "pass" : "fail",
    detail:
      inherited.length === 0
        ? "the README names none"
        : badOld.length === 0
          ? `${plural(inherited.length, "contract")}, all created before ${istMinute(tagS)}`
          : `created after the tag, or not found on the mirror node: ${badOld.map((r) => r.id).join(", ")}`,
  });

  const early = fresh.filter((r) => created.has(r.id) && (created.get(r.id) as number) > tagS && (created.get(r.id) as number) < startS);
  if (early.length > 0) {
    checks.push({
      name: BEFORE_WINDOW,
      status: "info",
      detail: early.map((r) => `${r.id} at ${istMinute(created.get(r.id) as number)}, ${ago(startS - (created.get(r.id) as number))} before the window`).join("; "),
    });
  }
  return checks;
}

/** `commits`: author times of every commit after the tag. */
export function checkCommits(commits: { hash: string; timeS: number }[], startS: number, endS: number): Check[] {
  if (commits.length === 0) return [{ name: "commits since the tag", status: "fail", detail: "none" }];
  const times = commits.map((c) => c.timeS);
  const checks: Check[] = [
    { name: "commits since the tag", status: "pass", detail: `${plural(commits.length, "commit")}, first ${istMinute(Math.min(...times))}, last ${istMinute(Math.max(...times))}` },
  ];
  const before = commits.filter((c) => c.timeS < startS).length;
  if (before > 0) checks.push({ name: "commits before the event window opened", status: "info", detail: `${plural(before, "commit")} after the tag but before ${istMinute(startS)}` });
  const after = commits.filter((c) => c.timeS > endS).length;
  if (after > 0) checks.push({ name: "commits after the event window closed", status: "info", detail: `${plural(after, "commit")} after ${istMinute(endS)}` });
  return checks;
}

export interface Change {
  status: string;
  path: string;
}

/** `git diff --name-status` output. A rename counts as the new path being added. */
export function parseNameStatus(text: string): Change[] {
  const out: Change[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const [status, ...paths] = line.split("\t");
    out.push({ status: status[0] === "R" || status[0] === "C" ? "A" : status[0], path: paths[paths.length - 1] });
  }
  return out;
}

/** `tagBoxFiles`: files under box/ in the tag's tree. `changes`: the diff from the tag to the current commit. */
export function checkPaths(tagBoxFiles: string[], changes: Change[]): Check[] {
  const added = changes.filter((c) => c.status === "A").length;
  const removed = changes.filter((c) => c.status === "D").length;
  const modified = changes.filter((c) => c.status !== "A" && c.status !== "D");
  const list = modified.map((c) => c.path);
  return [
    {
      name: "box/ is entirely new",
      status: tagBoxFiles.length === 0 ? "pass" : "fail",
      detail: tagBoxFiles.length === 0 ? "no file under box/ existed at the tag" : `${plural(tagBoxFiles.length, "file")} existed at the tag, for example ${tagBoxFiles.slice(0, 5).join(", ")}`,
    },
    { name: "files since the tag", status: "info", detail: `${added} added, ${modified.length} changed, ${removed} removed` },
    {
      name: "pre-existing files that were changed",
      status: "info",
      detail: list.length === 0 ? "none" : `${list.slice(0, 15).join(", ")}${list.length > 15 ? `, and ${list.length - 15} more` : ""}`,
    },
  ];
}
