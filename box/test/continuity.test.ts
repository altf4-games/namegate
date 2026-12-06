import { test } from "node:test";
import assert from "node:assert/strict";
import { EVENT_END_S, EVENT_START_S, istMinute, checkCommits, checkEntities, checkPaths, createdAtS, hederaRefs, parseNameStatus, type HederaRef } from "../src/continuity.js";

const TAG = 1_789_153_597; // the pre-agentic-markets tag
const START = EVENT_START_S;
const END = EVENT_END_S;

const c = (name: string, checks: { name: string; status: string; detail: string }[]) => {
  const found = checks.find((x) => x.name === name);
  assert.ok(found, `no check named "${name}" in ${checks.map((x) => x.name).join(" | ")}`);
  return found;
};

// ---- reading the README --------------------------------------------------------------------------------------------

const README = [
  "| BondServicer, second bond | Hedera testnet | [`0xc88400a0b4b93f885b5b679be10c7e0baed00dc4`](https://hashscan.io/testnet/contract/0xc88400a0b4b93f885b5b679be10c7e0baed00dc4) |",
  "| MandateBeacon | Sepolia | [`0x89bc`](https://sepolia.etherscan.io/address/0x89bcc0c96ddbde895f5368022cf79bd5767eac89) |",
  "| same contract again | Hedera testnet | [`0xc88400a0b4b93f885b5b679be10c7e0baed00dc4`](https://hashscan.io/testnet/contract/0xc88400a0b4b93f885b5b679be10c7e0baed00dc4) |",
  "the box's ledger (topic `0.0.11740991` for the second bond, `0.0.11724077` for the first)",
  "From NameGate v1, still in use: the distributor [`0xb4df64…39df39`](https://hashscan.io/testnet/contract/0xb4df646f3078e8f10a043e032cbe04cfa839df39), and the ATS bond [`0xA63036…5e9446`](https://hashscan.io/testnet/contract/0xA63036a8D19b2Cb75D0358e4970cA807585e9446).",
].join("\n");

test("contracts and topics are read from the README, Sepolia links are ignored, repeats are counted once", () => {
  const refs = hederaRefs(README);
  assert.deepEqual(
    refs.map((r) => [r.kind, r.id.toLowerCase(), r.inherited]),
    [
      ["contract", "0xc88400a0b4b93f885b5b679be10c7e0baed00dc4", false],
      ["topic", "0.0.11740991", false],
      ["topic", "0.0.11724077", false],
      ["contract", "0xb4df646f3078e8f10a043e032cbe04cfa839df39", true],
      ["contract", "0xa63036a8d19b2cb75d0358e4970ca807585e9446", true],
    ],
  );
});

test("only the line that begins 'From NameGate v1' marks contracts as inherited", () => {
  const refs = hederaRefs("see https://hashscan.io/testnet/contract/0x1111111111111111111111111111111111111111 and From NameGate v1 is mentioned here");
  assert.equal(refs[0].inherited, false);
});

// ---- creation times ---------------------------------------------------------------------------------------------------

const mirror = (table: Record<string, string | number>) => async (url: string) => {
  const hit = Object.entries(table).find(([k]) => url.endsWith(k));
  if (!hit) return { ok: false, status: 404, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => ({ created_timestamp: `${hit[1]}.123456789` }) };
};

test("a contract's creation time is read from the mirror node's contract record, a topic's from its topic record", async () => {
  const f = mirror({ "/contracts/0xabc": 1_796_451_686, "/topics/0.0.5": 1_796_451_912 });
  assert.equal(await createdAtS(f as never, "https://m", { kind: "contract", id: "0xabc", inherited: false }), 1_796_451_686);
  assert.equal(await createdAtS(f as never, "https://m", { kind: "topic", id: "0.0.5", inherited: false }), 1_796_451_912);
});

test("a mirror node that does not know the entity is an error, not a guess", async () => {
  await assert.rejects(() => createdAtS(mirror({}) as never, "https://m", { kind: "topic", id: "0.0.9", inherited: false }), /404/);
});

// ---- entities against the tag -------------------------------------------------------------------------------------------

const fresh: HederaRef = { kind: "contract", id: "0xnew", inherited: false };
const old: HederaRef = { kind: "contract", id: "0xold", inherited: true };

test("a new contract created after the tag passes; one created before the tag fails the 'new' claim", () => {
  const ok = checkEntities([fresh], new Map([["0xnew", TAG + 100]]), TAG, START);
  assert.equal(c("new on-chain things were created after the tag", ok).status, "pass");
  const bad = checkEntities([fresh], new Map([["0xnew", TAG - 100]]), TAG, START);
  assert.equal(c("new on-chain things were created after the tag", bad).status, "fail");
  assert.match(c("new on-chain things were created after the tag", bad).detail, /0xnew/);
});

test("a NameGate v1 contract must predate the tag; one created after it was mislabelled", () => {
  const ok = checkEntities([old], new Map([["0xold", TAG - 5]]), TAG, START);
  assert.equal(c("NameGate v1 contracts existed at the tag", ok).status, "pass");
  const bad = checkEntities([old], new Map([["0xold", TAG + 5]]), TAG, START);
  assert.equal(c("NameGate v1 contracts existed at the tag", bad).status, "fail");
});

test("things created after the tag but before the event window are shown as information, not as failures", () => {
  const checks = checkEntities([fresh], new Map([["0xnew", START - 3_600]]), TAG, START);
  assert.equal(c("new on-chain things were created after the tag", checks).status, "pass");
  const info = c("created before the event window opened", checks);
  assert.equal(info.status, "info");
  assert.match(info.detail, /0xnew/);
  assert.match(info.detail, /1 h 0 min before/);
});

test("nothing created before the window means no information row", () => {
  const checks = checkEntities([fresh], new Map([["0xnew", START + 10]]), TAG, START);
  assert.equal(checks.find((x) => x.name === "created before the event window opened"), undefined);
});

test("the exact tag second counts as before the tag for a new contract and as existing for a v1 one", () => {
  assert.equal(c("new on-chain things were created after the tag", checkEntities([fresh], new Map([["0xnew", TAG]]), TAG, START)).status, "fail");
  assert.equal(c("NameGate v1 contracts existed at the tag", checkEntities([old], new Map([["0xold", TAG]]), TAG, START)).status, "pass");
});

test("an entity the mirror node could not date fails the check by name", () => {
  const checks = checkEntities([fresh, old], new Map(), TAG, START);
  assert.equal(c("new on-chain things were created after the tag", checks).status, "fail");
  assert.equal(c("NameGate v1 contracts existed at the tag", checks).status, "fail");
});

// ---- commits -------------------------------------------------------------------------------------------------------------------

const commit = (i: number, timeS: number) => ({ hash: `h${i}`, timeS });

test("commits after the tag are counted with the first and last time", () => {
  const checks = checkCommits([commit(1, START + 60), commit(2, START + 120), commit(3, START + 3_600)], START, END);
  const row = c("commits since the tag", checks);
  assert.equal(row.status, "pass");
  assert.match(row.detail, /^3 commits/);
});

test("no commits after the tag fails", () => {
  assert.equal(c("commits since the tag", checkCommits([], START, END)).status, "fail");
});

test("commits before the event window are information, and so are commits after its end", () => {
  const checks = checkCommits([commit(1, START - 60), commit(2, START + 10), commit(3, END + 60)], START, END);
  assert.match(c("commits before the event window opened", checks).detail, /^1 commit/);
  assert.equal(c("commits before the event window opened", checks).status, "info");
  assert.match(c("commits after the event window closed", checks).detail, /^1 commit/);
  assert.equal(c("commits after the event window closed", checks).status, "info");
});

test("a commit exactly at the start or the end second is inside the window", () => {
  const checks = checkCommits([commit(1, START), commit(2, END)], START, END);
  assert.equal(checks.find((x) => x.name === "commits before the event window opened"), undefined);
  assert.equal(checks.find((x) => x.name === "commits after the event window closed"), undefined);
});

// ---- paths -----------------------------------------------------------------------------------------------------------------------

test("git's name-status output is parsed, renames are read as a delete and an add of the new path", () => {
  assert.deepEqual(parseNameStatus("A\tbox/a.ts\nM\tREADME.md\nD\told.ts\nR100\tfrom.ts\tto.ts\n"), [
    { status: "A", path: "box/a.ts" },
    { status: "M", path: "README.md" },
    { status: "D", path: "old.ts" },
    { status: "A", path: "to.ts" },
  ]);
  assert.deepEqual(parseNameStatus(""), []);
});

test("box/ must hold no file at the tag", () => {
  assert.equal(c("box/ is entirely new", checkPaths([], [{ status: "A", path: "box/x.ts" }])).status, "pass");
  const bad = checkPaths(["box/old.ts"], []);
  assert.equal(c("box/ is entirely new", bad).status, "fail");
  assert.match(c("box/ is entirely new", bad).detail, /box\/old\.ts/);
});

test("added, changed and removed files are counted, and the changed pre-existing files are listed", () => {
  const checks = checkPaths([], [
    { status: "A", path: "box/a.ts" },
    { status: "A", path: "box/b.ts" },
    { status: "M", path: "README.md" },
    { status: "M", path: "package.json" },
    { status: "D", path: "x" },
  ]);
  const counts = c("files since the tag", checks);
  assert.equal(counts.status, "info");
  assert.match(counts.detail, /2 added, 2 changed, 1 removed/);
  const changed = c("pre-existing files that were changed", checks);
  assert.equal(changed.status, "info");
  assert.match(changed.detail, /README\.md/);
  assert.match(changed.detail, /package\.json/);
});

// ---- pinned details ------------------------------------------------------------------------------------------------------------------

test("the event window is Thu 3 Dec 22:30 IST to Sun 6 Dec 22:30 IST, 72 hours", () => {
  assert.equal(EVENT_START_S, Date.UTC(2026, 11, 3, 17, 0, 0) / 1000);
  assert.equal(EVENT_END_S, Date.UTC(2026, 11, 6, 17, 0, 0) / 1000);
  assert.equal(istMinute(EVENT_START_S), "2026-12-03 22:30 IST");
  assert.equal(istMinute(EVENT_END_S), "2026-12-06 22:30 IST");
});

test("the same contract written in two cases is one reference", () => {
  const lower = "https://hashscan.io/testnet/contract/0xa63036a8d19b2cb75d0358e4970ca807585e9446";
  const upper = "https://hashscan.io/testnet/contract/0xA63036A8D19B2CB75D0358E4970CA807585E9446";
  assert.equal(hederaRefs(`${lower}\n${upper}`).length, 1);
});

test("a topic needs a seven-digit id on a line that says topic; account ids and short numbers are not topics", () => {
  assert.deepEqual(hederaRefs("topic 0.0.12345 and topic 0.0.123456").map((r) => r.id), ["0.0.123456"]);
  assert.deepEqual(hederaRefs("the operator account 0.0.10369499"), []);
});

test("a creation record without a time is an error", async () => {
  const f = async () => ({ ok: true, status: 200, json: async () => ({}) });
  await assert.rejects(() => createdAtS(f as never, "https://m", { kind: "topic", id: "0.0.9", inherited: false }), /no creation time/);
});

test("a README with no new things, or no v1 things, fails that check", () => {
  assert.equal(c("new on-chain things were created after the tag", checkEntities([old], new Map([["0xold", TAG - 5]]), TAG, START)).status, "fail");
  assert.equal(c("NameGate v1 contracts existed at the tag", checkEntities([fresh], new Map([["0xnew", TAG + 5]]), TAG, START)).status, "fail");
});

test("a thing created exactly when the window opens, or before the tag, gets no pre-window row", () => {
  assert.equal(checkEntities([fresh], new Map([["0xnew", START]]), TAG, START).find((x) => x.name === "created before the event window opened"), undefined);
  assert.equal(checkEntities([fresh], new Map([["0xnew", TAG - 100]]), TAG, START).find((x) => x.name === "created before the event window opened"), undefined);
});

test("the pre-window row gives hours and minutes", () => {
  const checks = checkEntities([fresh], new Map([["0xnew", START - 5_400]]), TAG, START);
  assert.match(c("created before the event window opened", checks).detail, /1 h 30 min before/);
});

test("the commit row names the first time before the last", () => {
  const row = c("commits since the tag", checkCommits([commit(1, START + 3_600), commit(2, START + 60)], START, END));
  assert.ok(row.detail.includes(`first ${istMinute(START + 60)}, last ${istMinute(START + 3_600)}`), row.detail);
});
