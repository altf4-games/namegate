// The lender agent as the challenger of a chip. What it acts on comes from chain, not from the box: the receipt key's
// public area is read from a registry event the chip's earlier binding emitted, the EK modulus from the registry's own
// EkVerified event. The chip then either answers the credential built for that key's TPM name, or it cannot.

import type { Hex } from "viem";

export interface BoundEvent { eventName: string; args: { ekHash: Hex; publicArea: Hex } }

/** The public area of the receipt key most recently bound to this chip, from the registry's Bound events. */
export function receiptAreaFromBound(events: BoundEvent[], ekHash: Hex): Buffer {
  const mine = events.filter((e) => e.eventName === "Bound" && e.args.ekHash.toLowerCase() === ekHash.toLowerCase());
  const last = mine[mine.length - 1];
  if (!last) throw new Error(`no Bound event for chip ${ekHash}: nothing on chain says which receipt key this chip holds`);
  return Buffer.from(last.args.publicArea.slice(2), "hex");
}

/** A challenger that is the issuer, the operator, the box's own account or the bond it challenges for proves nothing. */
export function assertIndependent(challenger: string, parties: Record<string, string>): void {
  for (const [role, address] of Object.entries(parties)) {
    if (address.toLowerCase() === challenger.toLowerCase()) throw new Error(`the challenger ${challenger} is the ${role}: a challenge by the party it is meant to check proves nothing`);
  }
}
