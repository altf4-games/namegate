// Every call ever made to the chip's trust contract, read from the mirror node and sorted into the steps of the trust chain,
// with the calls the contract refused and why. No DOM here.
import { SELECTORS } from "./selectors.js";
import { decodeRevert } from "./probe.js";
import { succeeded } from "./certModel.js";

const hex = (s) => String(s ?? "").replace(/^0x/, "").toLowerCase();

export const STEPS = [
  { fn: "verifyEk", title: "Genuine chip", what: "The chip's endorsement-key certificate checks out against Nuvoton's root key, on chain (P-256 signature verified in Solidity)." },
  { fn: "challenge", title: "Challenge posted", what: "An independent challenger encrypts a secret to that endorsement key, bound to one exact signing key, and posts only its hash." },
  { fn: "reveal", title: "Same chip holds the key", what: "Only a TPM holding that endorsement key, with that signing key loaded, can decrypt the secret. The box reveals it; the contract checks the hash, rebuilds the key's name and checks it is non-exportable." },
  { fn: "revealSeed", title: "Challenge auditable", what: "The challenger reveals its randomness, so anyone can rebuild the encrypted credential byte for byte and confirm it targeted the real chip." },
  { fn: "pledge", title: "Pledged once", what: "The chip signs a pledge to one bond. The registry is keyed by the chip, not the key: a second pledge reverts however many keys it makes." },
];

const FN_OF = Object.fromEntries(["verifyEk", "challenge", "reveal", "revealSeed", "pledge", "settleBatch", "trustRoot"].map((n) => [hex(SELECTORS[n]), n]));

export function callOf(r) {
  const fn = FN_OF[hex(r.function_parameters).slice(0, 8)] ?? null;
  if (!fn) return null;
  const ok = succeeded(r);
  const err = hex(r.error_message);
  return { fn, ok, hash: r.hash, atS: Number(String(r.timestamp).split(".")[0]), from: r.from, gasUsed: r.gas_used ?? null, reason: ok ? null : /^[0-9a-f]{8,}$/.test(err) ? decodeRevert(err) : { name: String(r.error_message), args: [], viaHook: false } };
}

/** All calls to the trust contract, oldest first. */
export async function readChipCalls(fetchFn, mirror, trust, pages = 6) {
  const out = [];
  let url = `${mirror}/api/v1/contracts/${trust}/results?order=asc&limit=100`;
  for (let i = 0; i < pages && url; i++) {
    const r = await fetchFn(url);
    if (!r.ok) throw new Error(`mirror contract results ${r.status}`);
    const j = await r.json();
    for (const x of j.results ?? []) {
      const c = callOf(x);
      if (c) out.push(c);
    }
    url = j.links?.next ? `${mirror}${j.links.next}` : null;
  }
  return out;
}

/** The first successful call of each step, and every refused call, in plain words. */
export function chainOf(calls) {
  const steps = STEPS.map((s) => ({ ...s, call: calls.find((c) => c.fn === s.fn && c.ok) ?? null }));
  const refused = calls.filter((c) => !c.ok).map((c) => ({ ...c, words: refusalWords(c) }));
  return { steps, refused, batches: calls.filter((c) => c.fn === "settleBatch" && c.ok).length };
}

export function refusalWords(c) {
  const n = c.reason?.name;
  const what = { verifyEk: "a certificate", challenge: "a challenge", reveal: "a key binding", revealSeed: "a seed", pledge: "a pledge", settleBatch: "a batch", trustRoot: "a root" }[c.fn] ?? c.fn;
  switch (n) {
    case "BadCertSignature": return `${what} whose signature does not verify against the trusted root (a self-made certificate)`;
    case "UntrustedRoot": return `${what} signed by a root that is not on the trusted list`;
    case "BadCert": return `${what} that is not a well-formed endorsement certificate`;
    case "AlreadyPledged": return `${what} for a chip that is already pledged to a bond (one pledge per chip)`;
    case "BadPublicArea": return `${what} for a key whose attributes say it could leave the chip`;
    case "NameMismatch": return `${what} whose key is not the one the challenge was made for`;
    case "BadCommit": return `${what} with a secret that does not match the posted hash`;
    case "BadSignature": return `${what} signed by something other than the bound chip key`;
    case "NotBound": return `${what} from a key that was never bound to the chip (a key made in software)`;
    case "NotChallenger": return `${what} from someone other than the challenger`;
    case "AlreadyRevealed": case "SeedAlreadyRevealed": return `${what} revealed twice`;
    default: return `${what} refused: ${n ?? "no reason given"}`;
  }
}
