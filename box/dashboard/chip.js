import { mountShell, el, txLink, addrLink } from "./shell.js";
import { draw } from "./dots.js";
import { CONFIG, istStamp } from "./model.js";
import { readCertificate } from "./certModel.js";
import { readChipCalls, chainOf } from "./chipModel.js";

const $ = (id) => document.getElementById(id);
const OFF = "#202523";
// The trust contract used for the on-chain demonstrations of what gets refused (a software certificate, a software key, a
// second pledge). The live bond's chip is on CONFIG.trust; both hold the same chip.
const DEMO_TRUST = "0x71e3482f5c5e9dab95168cbbcf7fbfeb69e14fcf";

mountShell("chip");

let cert = null;

function renderBoard() {
  const board = $("certboard");
  if (!cert) return;
  const w = board.clientWidth || 600;
  const lines = [
    { t: cert.issuer.CN ?? "unknown issuer", c: "#f0a030", rows: 11 },
    { t: `${cert.keyAlg}-${cert.keyBits} ENDORSEMENT KEY`, c: "#cfd3cb", rows: 9 },
    { t: `${cert.notBefore} TO ${cert.notAfter}`, c: "#cfd3cb", rows: 9 },
    { t: `SHA-256 ${cert.sha256.slice(0, 8)}..${cert.sha256.slice(-6)}`, c: "#62d26f", rows: 9 },
  ];
  board.replaceChildren(...lines.map((l) => {
    const c = document.createElement("canvas");
    c.className = "sign";
    draw(c, l.t.toUpperCase(), { rows: l.rows, fit: w, on: l.c, off: OFF, label: l.t });
    return c;
  }));
}

function renderCert() {
  renderBoard();
  $("plain").textContent = `The box sent this ${cert.bytes}-byte certificate to the trust contract, which checked its ${cert.signatureAlg} signature against Nuvoton's root key in Solidity (${cert.gasUsed?.toLocaleString("en-US") ?? "?"} gas). Every line above is decoded from those bytes in your browser, and the fingerprint is computed here, not typed in.`;
  $("facts").replaceChildren(
    el("span", "", `Issuer ${cert.issuer.O ?? ""}, ${cert.issuer.C ?? ""}. Subject: empty, as on every TPM endorsement certificate. Serial ${cert.serial}. Verified ${istStamp(cert.atS)}. Full fingerprint ${cert.sha256}. `),
    txLink(cert.tx, "verifyEk transaction"), el("span", "", " · "), addrLink(CONFIG.trust, "trust contract"),
  );
}

function renderPath(chain) {
  const rows = [el("h2", "", "The trust chain, step by step")];
  chain.steps.forEach((s, i) => {
    const row = el("div", `bid ${s.call ? "in" : "out"}`);
    const head = el("p", "bid-head");
    head.append(el("span", `led ${s.call ? "green" : ""}`), el("b", "", `${i + 1}. ${s.title}`));
    if (s.call) head.append(el("span", "faint", `${istStamp(s.call.atS)} · ${Number(s.call.gasUsed).toLocaleString("en-US")} gas`));
    row.append(head);
    const sub = el("p", "bid-sub");
    sub.append(el("span", "", s.what), el("span", "", " "));
    if (s.call) sub.append(txLink(s.call.hash, "tx"));
    else sub.append(el("span", "", "not on chain yet"));
    row.append(sub);
    rows.push(row);
  });
  rows.push(el("p", "small", "Then every batch of receipts the box sells is signed by that same key and checked on chain before the servicer credits a tinybar."));
  $("path").replaceChildren(...rows);
  const done = chain.steps.filter((s) => s.call).length;
  $("led").className = `led ${done === chain.steps.length ? "green" : "amber"}`;
  $("slot-text").textContent = `${done} of ${chain.steps.length} steps proven on chain`;
  document.body.dataset.verdict = done === chain.steps.length ? "COVERED" : "SHORT";
}

function renderRefused(chain) {
  const rows = [el("h2", "", "What the contract refused")];
  rows.push(el("p", "small", "On a trust contract I used to try the attacks, holding the same chip: real transactions that reverted, with the contract's own reason."));
  if (chain.refused.length === 0) rows.push(el("p", "faint", "nothing refused"));
  for (const r of chain.refused) {
    const row = el("div", "bid out");
    const head = el("p", "bid-head");
    head.append(el("span", "led red"), el("b", "", r.reason?.name ?? "refused"), el("span", "faint", istStamp(r.atS)));
    const sub = el("p", "bid-sub");
    sub.append(el("span", "", r.words), el("span", "", " "), txLink(r.hash, "tx"));
    row.append(head, sub);
    rows.push(row);
  }
  $("refused").replaceChildren(...rows);
}

async function load() {
  try {
    const [c, live, demo] = await Promise.all([
      readCertificate(fetch, CONFIG.mirror, CONFIG.trust),
      readChipCalls(fetch, CONFIG.mirror, CONFIG.trust),
      readChipCalls(fetch, CONFIG.mirror, DEMO_TRUST),
    ]);
    cert = c;
    renderCert();
    renderPath(chainOf(live));
    renderRefused(chainOf(demo));
  } catch (e) {
    $("led").className = "led red";
    $("slot-text").textContent = `cannot read the chain: ${e.message}`;
  }
}

window.addEventListener("resize", renderBoard);
load();
