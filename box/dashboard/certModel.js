// The chip page's certificate, read from the chain: the bytes the box sent to TpmTrust.verifyEk, decoded here with a small DER
// reader. Nothing about the certificate is typed into the page; issuer, dates and fingerprint come out of those bytes, and
// the fingerprint is computed in the visitor's browser. No DOM here.
import { SELECTORS } from "./selectors.js";

const hex = (s) => String(s ?? "").replace(/^0x/, "").toLowerCase();
const bytesOf = (h) => Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16));
/** The list endpoint has no status field: a call succeeded when it carries no error message. */
export const succeeded = (r) => !r.error_message || r.error_message === "0x";
const toHex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");

/** Splits verifyEk calldata into the certificate bytes and the root key coordinates the contract checked them against. */
export function decodeVerifyEk(calldata) {
  const h = hex(calldata);
  if (!h.startsWith(hex(SELECTORS.verifyEk))) throw new Error("not a verifyEk call");
  const a = h.slice(8);
  const off = Number(BigInt("0x" + a.slice(0, 64))) * 2;
  const rootX = "0x" + a.slice(64, 128);
  const rootY = "0x" + a.slice(128, 192);
  const len = Number(BigInt("0x" + a.slice(off, off + 64)));
  const cert = bytesOf(a.slice(off + 64, off + 64 + len * 2));
  if (cert.length !== len) throw new Error("certificate bytes cut short");
  return { cert, rootX, rootY };
}

/** One DER element at `i`: tag, where its content starts and ends. */
function tlv(b, i) {
  const tag = b[i];
  let len = b[i + 1];
  let start = i + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let k = 0; k < n; k++) len = len * 256 + b[i + 2 + k];
    start = i + 2 + n;
  }
  return { tag, start, end: start + len };
}
function children(b, el) {
  const out = [];
  for (let i = el.start; i < el.end; ) {
    const c = tlv(b, i);
    out.push(c);
    i = c.end;
  }
  return out;
}

const OIDS = {
  "2.5.4.3": "CN", "2.5.4.10": "O", "2.5.4.11": "OU", "2.5.4.6": "C", "2.5.4.8": "ST", "2.5.4.7": "L",
  "1.2.840.113549.1.1.1": "RSA", "1.2.840.10045.4.3.2": "ECDSA with SHA-256", "1.2.840.113549.1.1.11": "RSA with SHA-256",
};
function oid(b, el) {
  const v = b.slice(el.start, el.end);
  const parts = [Math.floor(v[0] / 40), v[0] % 40];
  let n = 0;
  for (let k = 1; k < v.length; k++) {
    n = n * 128 + (v[k] & 0x7f);
    if (!(v[k] & 0x80)) { parts.push(n); n = 0; }
  }
  return parts.join(".");
}
const text = (b, el) => new TextDecoder().decode(b.slice(el.start, el.end));

function name(b, el) {
  const out = {};
  for (const set of children(b, el)) for (const atv of children(b, set)) {
    const [k, v] = children(b, atv);
    out[OIDS[oid(b, k)] ?? oid(b, k)] = text(b, v);
  }
  return out;
}

function time(b, el) {
  const s = text(b, el);
  // UTCTime YYMMDDhhmmssZ (years 50-99 are 19xx) or GeneralizedTime YYYYMMDDhhmmssZ
  const y = el.end - el.start === 13 ? (Number(s.slice(0, 2)) >= 50 ? 1900 : 2000) + Number(s.slice(0, 2)) : Number(s.slice(0, 4));
  const r = el.end - el.start === 13 ? s.slice(2) : s.slice(4);
  return `${y}-${r.slice(0, 2)}-${r.slice(2, 4)}`;
}

/** The parts of an X.509 certificate the chip page shows. */
export function parseCert(cert) {
  const top = tlv(cert, 0);
  const [tbs, sigAlg] = children(cert, top);
  let f = children(cert, tbs);
  if (f[0].tag === 0xa0) f = f.slice(1); // explicit version
  const [serial, , issuer, validity, subject, spki] = f;
  const [nb, na] = children(cert, validity);
  const [spkiAlg, spkiBits] = children(cert, spki);
  const keyAlg = OIDS[oid(cert, children(cert, spkiAlg)[0])] ?? "unknown";
  let keyBits = null;
  if (keyAlg === "RSA") {
    const rsa = tlv(cert, spkiBits.start + 1); // skip the BIT STRING's unused-bits byte
    const [mod] = children(cert, rsa);
    let m = cert.slice(mod.start, mod.end);
    while (m.length && m[0] === 0) m = m.slice(1);
    keyBits = m.length * 8;
  }
  return {
    bytes: cert.length,
    serial: toHex(cert.slice(serial.start, serial.end)),
    issuer: name(cert, issuer),
    subject: name(cert, subject),
    notBefore: time(cert, nb),
    notAfter: time(cert, na),
    keyAlg,
    keyBits,
    signatureAlg: OIDS[oid(cert, children(cert, sigAlg)[0])] ?? "unknown",
  };
}

export async function sha256Hex(u8) {
  const d = await crypto.subtle.digest("SHA-256", u8);
  return toHex(new Uint8Array(d));
}

/** Finds the verifyEk call on the trust contract and returns the certificate it carried, parsed, with its fingerprint. */
export async function readCertificate(fetchFn, mirror, trust) {
  let url = `${mirror}/api/v1/contracts/${trust}/results?order=asc&limit=25`;
  for (let page = 0; page < 4 && url; page++) {
    const r = await fetchFn(url);
    if (!r.ok) throw new Error(`mirror contract results ${r.status}`);
    const j = await r.json();
    const hit = (j.results ?? []).find((x) => hex(x.function_parameters).startsWith(hex(SELECTORS.verifyEk)) && succeeded(x));
    if (hit) {
      const { cert, rootX, rootY } = decodeVerifyEk(hit.function_parameters);
      return { ...parseCert(cert), sha256: await sha256Hex(cert), rootX, rootY, tx: hit.hash, atS: Number(String(hit.timestamp).split(".")[0]), gasUsed: hit.gas_used ?? null };
    }
    url = j.links?.next ? `${mirror}${j.links.next}` : null;
  }
  throw new Error("no successful verifyEk call found on the trust contract");
}
