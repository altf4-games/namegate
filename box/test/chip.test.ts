import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { chipFacts, couponHistory, type ChipEvents } from "../agent/chip.js";
import { makeCredential, nameOf, encodeMaterial } from "../src/credential.js";

const hex = (b: Buffer) => `0x${b.toString("hex")}`;
const EK = "0xaaaa";
const SERVICER = "0xSERVICER";

// A real RSA-2048 key stands in for the chip's endorsement key: the credential is built by the real MakeCredential code.
const modulus = Buffer.from(generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "jwk" }).n!, "base64url");
const area = Buffer.from("receipt key public area, any bytes the name is taken over");
const secret = Buffer.alloc(32, 7);
const made = makeCredential({ ekModulus: modulus, name: nameOf(area), secret });

function events(over: Partial<{ [K in keyof ChipEvents]: ChipEvents[K] }> = {}): ChipEvents {
  return {
    ekVerified: [{ ekHash: EK, modulus: hex(modulus), atS: "100" }],
    challenged: [{ id: "1", ekHash: EK, challenger: "0xLENDER", credential: hex(made.file), atS: "110" }],
    bound: [{ id: "1", ekHash: EK, secret: hex(secret), publicArea: hex(area), atS: "120" }],
    seedRevealed: [{ id: "1", seed: hex(encodeMaterial(made.material)), atS: "130" }],
    pledged: [{ ekHash: EK, bond: SERVICER, atS: "140" }],
    ...over,
  };
}

test("a chip whose certificate was verified, whose credential matches and which is pledged to this servicer reads that way", () => {
  const f = chipFacts({ trust: "0xTRUST", ekHash: EK, servicer: SERVICER }, events());
  assert.equal(f.ekVerified, true);
  assert.equal(f.pledgedToThisServicer, true);
  assert.deepEqual(f.challenges, [{ id: "1", challenger: "0xLENDER", challengedAtS: 110, boundAtS: 120, seedRevealed: true, credentialAudit: "matches" }]);
});

test("a chip the contract never verified is reported as not verified", () => {
  const f = chipFacts({ trust: "0xT", ekHash: EK, servicer: SERVICER }, events({ ekVerified: [] }));
  assert.equal(f.ekVerified, false);
  assert.equal(f.challenges[0].credentialAudit, "not auditable: no EkVerified event for this chip");
});

test("events of another chip are ignored", () => {
  const f = chipFacts({ trust: "0xT", ekHash: EK, servicer: SERVICER }, events({
    ekVerified: [{ ekHash: "0xbbbb", modulus: hex(modulus), atS: "1" }],
    challenged: [{ id: "9", ekHash: "0xbbbb", challenger: "0xX", credential: "0x", atS: "1" }],
    pledged: [{ ekHash: "0xbbbb", bond: SERVICER, atS: "1" }],
  }));
  assert.equal(f.ekVerified, false);
  assert.deepEqual(f.challenges, []);
  assert.equal(f.pledgedToThisServicer, false);
});

test("a pledge to a different bond is not a pledge to this servicer, and pledges are listed", () => {
  const f = chipFacts({ trust: "0xT", ekHash: EK, servicer: SERVICER }, events({ pledged: [{ ekHash: EK, bond: "0xOTHER", atS: "5" }] }));
  assert.equal(f.pledgedToThisServicer, false);
  assert.deepEqual(f.pledges, [{ bond: "0xOTHER", atS: 5 }]);
});

test("addresses compare case-insensitively", () => {
  const f = chipFacts({ trust: "0xT", ekHash: EK.toUpperCase().replace("0X", "0x"), servicer: SERVICER.toLowerCase() }, events({ pledged: [{ ekHash: EK, bond: SERVICER.toUpperCase().replace("0X", "0x"), atS: "5" }] }));
  assert.equal(f.pledgedToThisServicer, true);
  assert.equal(f.ekVerified, true);
});

test("a credential posted for another key name does not match", () => {
  const other = makeCredential({ ekModulus: modulus, name: nameOf(Buffer.from("a different key")), secret, material: made.material });
  const f = chipFacts({ trust: "0xT", ekHash: EK, servicer: SERVICER }, events({ challenged: [{ id: "1", ekHash: EK, challenger: "0xLENDER", credential: hex(other.file), atS: "110" }] }));
  assert.equal(f.challenges[0].credentialAudit, "does not match");
});

test("a revealed secret that is not the one inside the credential does not match", () => {
  const f = chipFacts({ trust: "0xT", ekHash: EK, servicer: SERVICER }, events({ bound: [{ id: "1", ekHash: EK, secret: hex(Buffer.alloc(32, 8)), publicArea: hex(area), atS: "120" }] }));
  assert.equal(f.challenges[0].credentialAudit, "does not match");
});

test("wrong seed material does not match", () => {
  const f = chipFacts({ trust: "0xT", ekHash: EK, servicer: SERVICER }, events({ seedRevealed: [{ id: "1", seed: hex(Buffer.alloc(64, 1)), atS: "130" }] }));
  assert.equal(f.challenges[0].credentialAudit, "does not match");
});

test("a challenge whose secret was not revealed, or whose seed is still secret, says why it cannot be audited", () => {
  let f = chipFacts({ trust: "0xT", ekHash: EK, servicer: SERVICER }, events({ bound: [], seedRevealed: [] }));
  assert.deepEqual(f.challenges[0], { id: "1", challenger: "0xLENDER", challengedAtS: 110, boundAtS: null, seedRevealed: false, credentialAudit: "not auditable: the box has not revealed the secret (no Bound event)" });
  f = chipFacts({ trust: "0xT", ekHash: EK, servicer: SERVICER }, events({ seedRevealed: [] }));
  assert.equal(f.challenges[0].credentialAudit, "not auditable: the challenger has not revealed the seed (no SeedRevealed event)");
  assert.equal(f.challenges[0].boundAtS, 120);
});

test("each challenge is matched to its own Bound and SeedRevealed events by id", () => {
  const second = makeCredential({ ekModulus: modulus, name: nameOf(area), secret: Buffer.alloc(32, 9) });
  const f = chipFacts({ trust: "0xT", ekHash: EK, servicer: SERVICER }, events({
    challenged: [
      { id: "1", ekHash: EK, challenger: "0xL1", credential: hex(made.file), atS: "110" },
      { id: "2", ekHash: EK, challenger: "0xL2", credential: hex(second.file), atS: "210" },
    ],
    bound: [
      { id: "2", ekHash: EK, secret: hex(Buffer.alloc(32, 9)), publicArea: hex(area), atS: "220" },
      { id: "1", ekHash: EK, secret: hex(secret), publicArea: hex(area), atS: "120" },
    ],
    seedRevealed: [
      { id: "2", seed: hex(encodeMaterial(second.material)), atS: "230" },
      { id: "1", seed: hex(encodeMaterial(made.material)), atS: "130" },
    ],
  }));
  assert.deepEqual(f.challenges.map((c) => [c.id, c.challenger, c.credentialAudit]), [["1", "0xL1", "matches"], ["2", "0xL2", "matches"]]);
});

test("garbage hex in an event is reported, not thrown", () => {
  const f = chipFacts({ trust: "0xT", ekHash: EK, servicer: SERVICER }, events({ challenged: [{ id: "1", ekHash: EK, challenger: "0xLENDER", credential: "0xzz", atS: "110" }] }));
  assert.equal(f.challenges[0].credentialAudit, "does not match");
});

test("seed material of the wrong length is reported as no match, not thrown", () => {
  const f = chipFacts({ trust: "0xT", ekHash: EK, servicer: SERVICER }, events({ seedRevealed: [{ id: "1", seed: hex(Buffer.alloc(10, 1)), atS: "130" }] }));
  assert.equal(f.challenges[0].credentialAudit, "does not match");
});

test("the earlier bond is empty until the chain reader fills it in", () => {
  assert.equal(chipFacts({ trust: "0xT", ekHash: EK, servicer: SERVICER }, events()).earlierBond, null);
});

test("coupons that paid what was due, or more, count as paid in full; less than due counts as short", () => {
  assert.deepEqual(couponHistory([]), { couponsPaidInFull: 0, couponsShort: 0 });
  assert.deepEqual(
    couponHistory([
      { index: "1", due: "100000000", paid: "100000000", shortfall: "0" },
      { index: "2", due: "100000000", paid: "100000000", shortfall: "0" },
      { index: "3", due: "100000000", paid: "0", shortfall: "100000000" },
      { index: "4", due: "200000000", paid: "93400000", shortfall: "106600000" },
      { index: "5", due: "100000000", paid: "100000001", shortfall: "0" },
    ]),
    { couponsPaidInFull: 3, couponsShort: 2 },
  );
});

test("a coupon that paid exactly what was due is not short, and one tinybar under is", () => {
  assert.deepEqual(couponHistory([{ index: "1", due: "10", paid: "10", shortfall: "0" }]), { couponsPaidInFull: 1, couponsShort: 0 });
  assert.deepEqual(couponHistory([{ index: "1", due: "10", paid: "9", shortfall: "1" }]), { couponsPaidInFull: 0, couponsShort: 1 });
});
