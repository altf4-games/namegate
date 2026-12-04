import { CONFIG, readChain, readTopic, deriveView, istTime, istStamp, clock, hbar, shortId } from "./model.js";
import { draw } from "./dots.js";
import { mountShell } from "./shell.js";

mountShell("coupon");

const $ = (id) => document.getElementById(id);
const COLORS = { green: "#62d26f", amber: "#f0a030", red: "#e5483a", grey: "#9aa095" };
const OFF = "#202523";
const LED_OF = { COVERED: "green", MATURED: "green", SHORT: "amber", STALLED: "red", SWEEP: "red", STOPPED: "red", "NOT STARTED": "grey" };

let view = null;
let loadError = null;

// ---- the receipt: DOM built with textContent, nothing from the network goes through innerHTML ----------------
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function line(label, value, cls = "") {
  const p = el("p", `line ${cls}`.trim());
  p.append(el("span", "k", label), el("span", "v", value));
  return p;
}

function tearEdge(paper) {
  const w = paper.clientWidth || 440;
  const step = 9;
  const pts = ["0 0", "100% 0"];
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let x = w; x >= 0; x -= step) pts.push(`${x}px calc(100% - ${rnd() < 0.5 ? 0 : 5 + Math.floor(rnd() * 4)}px)`);
  paper.style.setProperty("--tear", pts.join(", "));
}

function rescueOf(q) {
  const r = q && q.rescue;
  return r ? { discount: Number(r.discountBps) / 100, full: BigInt(r.fullPriceTinybar), why: r.why } : null;
}

function verdictCopy(v) {
  const c = v.chain;
  const short = hbar(v.shortfall);
  switch (v.verdict) {
    case "COVERED": return `The reserve holds ${hbar(c.reserve)} HBAR and the next coupon needs ${hbar(c.target)}. Paid calls keep arriving; anything above the line goes to the machine's operator.`;
    case "SHORT": return `The reserve is ${short} HBAR short of the next coupon. Every call anyone pays for goes into the reserve first, and while it is short the box sells cheaper the closer the coupon gets.`;
    case "NOT STARTED": return `The coupon chain has not been started yet. The reserve holds ${hbar(c.reserve)} HBAR toward the ${hbar(c.target)} the first coupon needs; the box keeps selling and the reserve keeps filling.`;
    case "MATURED": return `All ${c.couponCount} coupons were paid and the bond has matured.`;
    case "SWEEP": return `A coupon was missed. Until the arrears are cleared the box's revenue goes entirely to the lenders.`;
    case "STALLED": return `The scheduled coupon call is overdue. Anyone can wake the chain with kick().`;
    case "STOPPED": return `The coupon chain stopped before maturity.`;
    default: return "";
  }
}

function renderReceipt() {
  const paper = $("paper");
  if (!view) return;
  const v = view;
  const c = v.chain;
  const nowS = Math.floor(Date.now() / 1000);
  const out = [];
  const add = (node) => out.push(node);

  add(el("span", "line head", "Box Bond"));
  add(el("p", "line sub", `reserve receipt, printed ${istStamp(nowS)}`));
  add(el("p", "line sub", "Dell OptiPlex 7040 with a Nuvoton TPM 2.0"));
  add(el("hr"));

  add(el("h2", "", "The next coupon"));
  add(line("coupon", c.couponCount > 0n ? `${Math.min(Number(c.couponsDone) + 1, Number(c.couponCount))} of ${c.couponCount}` : "none planned"));
  add(line("due at", c.running ? istStamp(Number(c.nextCouponAt)) : "not scheduled"));
  add(line("needs", `${hbar(c.target)} HBAR`));
  add(line("reserve holds", `${hbar(c.reserve)} HBAR`, "big"));
  add(line(v.shortfall > 0n ? "still short" : "covered", v.shortfall > 0n ? `${hbar(v.shortfall)} HBAR` : "yes"));
  if (c.arrears > 0n) add(line("arrears", `${hbar(c.arrears)} HBAR`));
  add(el("hr"));

  add(el("h2", "", "What a call costs now"));
  const q = v.quote;
  const r = rescueOf(q);
  if (!q) add(el("p", "line faint", loadError ? "the box did not answer" : "asking the box"));
  else {
    add(line("price per call", `${hbar(BigInt(q.payment.amountTinybar), 4)} HBAR`));
    if (r && r.discount > 0) {
      add(line("rescue discount", `${r.discount}% off`, "stamp"));
      add(line("full price", `${hbar(r.full, 4)} HBAR`, "faint"));
    } else add(line("rescue discount", "none, nothing to rescue", "faint"));
  }
  add(el("hr"));

  add(el("h2", "", "The chip"));
  add(line("endorsement key", shortId(CONFIG.ekHash)));
  add(line("cert verified on chain", c.chipVerifiedAt ? istStamp(c.chipVerifiedAt) : "no"));
  add(line("pledged to one bond", c.chipPledged ? "yes" : "no"));
  add(line("batches seen on the ledger", String(v.batches.length)));
  add(el("p", "line faint", "The chip signs batches of receipts. It proves which chip signed, not that the buyers are honest."));
  add(el("hr"));

  add(el("h2", "", "Registered agents"));
  CONFIG.agents.forEach((a) => add(line(a.name, `ERC-8004 id ${a.id}`)));
  add(el("p", "line faint", `Hedera testnet registry ${shortId(CONFIG.registry)}. A registration says who the agent is, not that it is trustworthy.`));
  add(el("hr"));

  add(el("h2", "", "Batches the chip signed"));
  if (v.batches.length === 0) add(el("p", "line faint", "none in the latest messages"));
  v.batches.slice(0, 6).forEach((b, i) => add(line(`#${b.nonce}  ${b.receipts} receipt${b.receipts === 1 ? "" : "s"}  ${istTime(b.at)}`, `${hbar(b.totalTinybar)} HBAR`, i > 3 ? "ink-2" : i > 1 ? "ink-1" : "")));
  const st = v.settlement;
  if (st) {
    add(line("paid calls waiting to settle", String(st.pendingReceipts)));
    if (st.failedAttempts) add(line("settling is failing", `${st.failedAttempts} tries in a row`, "stamp"));
    if (st.failedAttempts && st.lastError) add(el("p", "line faint", `last error: ${st.lastError}`));
    if (st.submitterBalanceTinybar !== null) add(line("account that submits batches holds", `${hbar(BigInt(st.submitterBalanceTinybar))} HBAR`));
    add(el("p", "line faint", `from the box's own heartbeat at ${istTime(st.at)}`));
  }
  add(el("hr"));

  add(el("h2", "", "Who paid"));
  if (v.revenue.length === 0) add(el("p", "line faint", "no paid calls in the latest messages"));
  v.revenue.slice(0, 8).forEach((x, i) => add(line(`${shortId(x.payer)}  ${istTime(x.at)}`, `${hbar(x.amountTinybar)} HBAR`, i > 5 ? "ink-2" : i > 2 ? "ink-1" : "")));
  add(el("p", "line faint", `${v.distinctPayers} distinct payer${v.distinctPayers === 1 ? "" : "s"} among the latest ${v.revenue.length} calls. Some of them are accounts I funded: see the README.`));
  add(el("hr"));

  add(el("h2", "", "What the box paid for"));
  if (v.costs.length === 0) add(el("p", "line faint", "nothing in the latest messages"));
  v.costs.slice(0, 3).forEach((x) => add(line(`${x.counterparty}  ${istTime(x.at)}`, `${x.amount} units of ${x.asset}`)));

  add(el("p", "cut", "- - - - - - - - - - - -"));
  add(el("h2", "", "Push it over the line"));
  add(el("p", "line", "Any Hedera account can pay the box with x402. One paid call is one receipt; the chip signs the batch, and the servicer fills the reserve first."));
  const base = CONFIG.box;
  add(el("code", "", `POST ${base}/v1/complete\n{"prompt":"hello","max_tokens":24}`));

  out.forEach((n, i) => n.style.setProperty("--n", String(Math.min(i, 40))));
  paper.replaceChildren(...out);
  tearEdge(paper);
}

function drawBrand() {
  const fit = $("brand").parentElement.clientWidth;
  draw($("brand"), "BOX BOND", { rows: 9, fit: Math.round(fit * 0.42), on: "#cfd3cb", off: OFF, label: "Box Bond" });
}

// ---- the sign ----------------------------------------------------------------------------------------------
function renderSign() {
  const v = view;
  if (!v) return;
  const verdict = v.verdict;
  document.body.dataset.verdict = verdict;
  const color = COLORS[LED_OF[verdict] ?? "grey"];
  const fit = $("verdict").parentElement.clientWidth;
  draw($("verdict"), verdict, { rows: 11, fit, on: color, off: OFF, label: verdict });

  const nowS = Math.floor(Date.now() / 1000);
  const left = v.chain.running ? Number(v.chain.nextCouponAt) - nowS : null;
  $("clock-label").textContent = left === null ? (verdict === "MATURED" ? "all coupons paid" : "coupon clock") : left < 0 ? "coupon overdue by" : "next coupon in";
  draw($("clock"), left === null ? "--:--" : clock(Math.abs(left)), { rows: 11, fit: Math.round(fit * 0.72), on: color, off: OFF, label: left === null ? "no coupon scheduled" : clock(left) });

  // the reserve against the line it has to reach
  const cells = 40;
  const t = v.chain.target;
  const filled = t > 0n ? Number((v.chain.reserve * BigInt(cells)) / t) : 0;
  const g = $("gauge");
  if (g.children.length !== cells) g.replaceChildren(...Array.from({ length: cells }, () => document.createElement("i")));
  [...g.children].forEach((cell, i) => { cell.className = (i < Math.min(filled, cells) ? "on" : "") + (i === cells - 1 ? " mark" : ""); });
  $("gauge-note").replaceChildren(el("span", "", `reserve ${hbar(v.chain.reserve)} HBAR`), el("span", "", `coupon ${hbar(t)} HBAR`));
  $("plain").textContent = verdictCopy(v);
}

function renderSlot() {
  const led = $("led");
  const text = $("slot-text");
  if (!view) {
    if (loadError) { led.className = "led red"; text.textContent = `cannot read the ledger: ${loadError}`; }
    return;
  }
  const nowS = Math.floor(Date.now() / 1000);
  const p = view.presence;
  if (p.status === "online") { led.className = "led green"; text.textContent = `box online, last heard ${clock(nowS - p.lastSeen)} ago`; }
  else if (p.status === "offline") { led.className = "led"; text.textContent = `box offline: silent since ${istStamp(p.lastSeen)}`; }
  else { led.className = "led"; text.textContent = "box never seen on the ledger"; }
}

let quote = null;

async function loadQuote() {
  const boxBase = location.hostname.endsWith("ngrok-free.app") ? "" : CONFIG.box;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(`${boxBase}/info`, { cache: "no-store", headers: { "ngrok-skip-browser-warning": "1" }, signal: ctl.signal });
    quote = r.ok ? await r.json() : null;
  } catch {
    quote = null;
  } finally {
    clearTimeout(t);
  }
  if (view) { view = { ...view, quote }; renderReceipt(); }
}

async function load() {
  try {
    const [chain, events] = await Promise.all([readChain(fetch), readTopic(fetch)]);
    view = deriveView(chain, events, quote, Math.floor(Date.now() / 1000));
    loadError = null;
    renderSign();
    renderReceipt();
  } catch (e) {
    loadError = e.message;
  }
  renderSlot();
  loadQuote();
}

setInterval(() => { if (view) { renderSign(); renderSlot(); } }, 1000);
setInterval(load, 15000);
window.addEventListener("resize", () => { drawBrand(); if (view) { renderSign(); tearEdge($("paper")); } });
drawBrand();
load();
