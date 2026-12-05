// What a lender agent reads about the chip behind a machine's receipts, from the TPM trust contract's own events.
// Code only gathers and re-computes (the credential audit is the same byte-for-byte rebuild anyone can run); it draws no
// conclusion: the model sees these facts next to the revenue and decides what they are worth.
import { auditCredential, decodeMaterial, nameOf } from "../src/credential.js";

type Ev = Record<string, string>;

/** Decoded events of the trust contract, oldest first, each with the consensus second (`atS`). Bytes are 0x-hex strings. */
export interface ChipEvents {
  ekVerified: Ev[];
  challenged: Ev[];
  bound: Ev[];
  seedRevealed: Ev[];
  pledged: Ev[];
}

export interface ChipFacts {
  trust: string;
  ekHash: string;
  ekVerified: boolean;
  ekVerifiedAtS: number | null;
  pledges: Array<{ bond: string; atS: number }>;
  pledgedToThisServicer: boolean;
  challenges: Array<{ id: string; challenger: string; challengedAtS: number; boundAtS: number | null; seedRevealed: boolean; credentialAudit: string }>;
  /** What the chip's previous bond did, when this trust contract names a predecessor registry that held the chip. Null otherwise. */
  earlierBond: EarlierBond | null;
  note: string;
}

/** The facts about the bond this chip backed before, read from that bond itself: its numbers and its coupon history. Nothing is concluded here. */
export interface EarlierBond {
  registry: string;
  bond: string;
  couponsDone: string;
  couponCount: string;
  arrears: string;
  totalCreditedTinybar: string;
  totalToDistributorTinybar: string;
  /** From the CouponPaid events: coupons that paid everything due, and coupons that paid less than was due (a shortfall). */
  couponsPaidInFull: number;
  couponsShort: number;
}

/** Counts coupons from the earlier servicer's CouponPaid events: a coupon is short when it paid less than was due. */
export function couponHistory(events: Ev[]): { couponsPaidInFull: number; couponsShort: number } {
  let full = 0;
  let short = 0;
  for (const e of events) {
    if (BigInt(e.paid) >= BigInt(e.due)) full++;
    else short++;
  }
  return { couponsPaidInFull: full, couponsShort: short };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const bytes = (h: string) => Buffer.from(h.replace(/^0x/, ""), "hex");

export function chipFacts(id: { trust: string; ekHash: string; servicer: string }, e: ChipEvents): ChipFacts {
  const mine = (x: Ev) => same(x.ekHash, id.ekHash);
  const verified = e.ekVerified.find(mine);
  const pledges = e.pledged.filter(mine).map((p) => ({ bond: p.bond, atS: Number(p.atS) }));

  const challenges = e.challenged.filter(mine).map((c) => {
    const bound = e.bound.find((b) => b.id === c.id);
    const seed = e.seedRevealed.find((s) => s.id === c.id);
    let credentialAudit: string;
    if (!verified) credentialAudit = "not auditable: no EkVerified event for this chip";
    else if (!bound) credentialAudit = "not auditable: the box has not revealed the secret (no Bound event)";
    else if (!seed) credentialAudit = "not auditable: the challenger has not revealed the seed (no SeedRevealed event)";
    else {
      let ok = false;
      try {
        ok = auditCredential({ file: bytes(c.credential), ekModulus: bytes(verified.modulus), name: nameOf(bytes(bound.publicArea)), secret: bytes(bound.secret), material: decodeMaterial(bytes(seed.seed)) });
      } catch {
        ok = false;
      }
      credentialAudit = ok ? "matches" : "does not match";
    }
    return { id: c.id, challenger: c.challenger, challengedAtS: Number(c.atS), boundAtS: bound ? Number(bound.atS) : null, seedRevealed: Boolean(seed), credentialAudit };
  });

  return {
    trust: id.trust,
    ekHash: id.ekHash,
    ekVerified: Boolean(verified),
    ekVerifiedAtS: verified ? Number(verified.atS) : null,
    pledges,
    pledgedToThisServicer: pledges.some((p) => same(p.bond, id.servicer)),
    challenges,
    earlierBond: null,
    note: "ekVerified: the contract checked this endorsement key's certificate against its trusted root. A credential audit that matches means a challenger encrypted a secret to that key and the receipt key's TPM name, and the box revealed the secret, so only a TPM holding that key could have. It does not say the buyers are honest.",
  };
}
