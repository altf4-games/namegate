import { test } from "node:test";
import assert from "node:assert/strict";
import { dueLabels, IN_FLIGHT_S, MAX_STALENESS_S, REFRESH_AFTER_S, type Entry } from "../src/refresh.js";

const NOW = 1_800_000_000;
const e = (label: string, over: Partial<Entry> = {}): Entry => ({ label, staleS: 60, authorized: true, lastSentS: null, ...over });

test("a fresh, authorised record is left alone", () => {
  assert.deepEqual(dueLabels([e("lendera")], NOW), []);
});

test("a record is republished once it is REFRESH_AFTER_S old, not a second before", () => {
  assert.deepEqual(dueLabels([e("a", { staleS: REFRESH_AFTER_S - 1 })], NOW), []);
  assert.deepEqual(dueLabels([e("a", { staleS: REFRESH_AFTER_S })], NOW), ["a"]);
});

test("the refresh threshold leaves slack before the mirror drops the record", () => {
  assert.ok(REFRESH_AFTER_S <= MAX_STALENESS_S - 6 * 3_600);
});

test("a record the mirror has never held is due", () => {
  assert.deepEqual(dueLabels([e("a", { staleS: null, authorized: false })], NOW), ["a"]);
});

test("a record that is no longer authorised is due even if it looks young", () => {
  assert.deepEqual(dueLabels([e("a", { staleS: 60, authorized: false })], NOW), ["a"]);
});

test("a label whose message is still in flight is not sent again, even if it looks stale or unauthorised", () => {
  const justSent = NOW - (IN_FLIGHT_S - 1);
  assert.deepEqual(dueLabels([e("a", { staleS: REFRESH_AFTER_S * 2, authorized: false, lastSentS: justSent }), e("b", { staleS: null, authorized: false, lastSentS: justSent })], NOW), []);
});

test("once the in-flight window has passed, a label that still looks stale is sent again", () => {
  assert.deepEqual(dueLabels([e("a", { staleS: REFRESH_AFTER_S * 2, lastSentS: NOW - IN_FLIGHT_S })], NOW), ["a"]);
});

test("only the due labels come back, in the order given", () => {
  const out = dueLabels([e("x"), e("y", { staleS: REFRESH_AFTER_S }), e("z"), e("w", { authorized: false })], NOW);
  assert.deepEqual(out, ["y", "w"]);
});

test("the in-flight window covers the measured delivery time (1,157 s) with room to spare", () => {
  assert.ok(IN_FLIGHT_S >= 1_157 * 2);
});
