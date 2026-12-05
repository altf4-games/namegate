import { test } from "node:test";
import assert from "node:assert/strict";
import { assertIndependent, receiptAreaFromBound } from "../src/lenderChallenge.js";

const EK = "0x" + "ab".repeat(32);
const OTHER = "0x" + "22".repeat(32);
const bound = (ekHash: string, area: string, eventName = "Bound") => ({ eventName, args: { ekHash: ekHash as `0x${string}`, publicArea: ("0x" + area) as `0x${string}` } });

test("the receipt key's public area is the latest Bound event for this chip", () => {
  const area = receiptAreaFromBound([bound(EK, "aa01"), bound(OTHER, "bb02"), bound(EK, "cc03")], EK as `0x${string}`);
  assert.equal(area.toString("hex"), "cc03");
});

test("a chip with no Bound event has no receipt key to challenge", () => {
  assert.throws(() => receiptAreaFromBound([bound(OTHER, "bb02")], EK as `0x${string}`), /no Bound event/);
  assert.throws(() => receiptAreaFromBound([], EK as `0x${string}`), /no Bound event/);
});

test("events of another name are not receipt keys", () => {
  assert.throws(() => receiptAreaFromBound([bound(EK, "aa01", "Challenged")], EK as `0x${string}`), /no Bound event/);
});

test("the chip hash is matched without regard to letter case", () => {
  const area = receiptAreaFromBound([bound(EK.toUpperCase().replace("0X", "0x"), "aa01")], EK as `0x${string}`);
  assert.equal(area.toString("hex"), "aa01");
});

test("a challenger that is one of the parties it checks is refused, whatever the letter case", () => {
  assert.throws(() => assertIndependent("0xAbC0", { issuer: "0xabc0", operator: "0x1234" }), /is the issuer/);
  assert.throws(() => assertIndependent("0x1234", { issuer: "0xabc0", operator: "0x1234" }), /is the operator/);
});

test("a challenger that is nobody it checks is accepted", () => {
  assert.doesNotThrow(() => assertIndependent("0x9999", { issuer: "0xabc0", operator: "0x1234", "box account": "0x5678" }));
});
