import { mountShell, el, txLink } from "./shell.js";
import { draw } from "./dots.js";
import { CONFIG, readTopic, deriveView, readChain, hbar, istTime, istStamp, clock, shortId } from "./model.js";

const $ = (id) => document.getElementById(id);
const OFF = "#202523";
mountShell("box");

let view = null;
let quote = null;

async function loadQuote() {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(`${CONFIG.box}/info`, { cache: "no-store", headers: { "ngrok-skip-browser-warning": "1" }, signal: ctl.signal });
    quote = r.ok ? await r.json() : null;
  } catch { quote = null; } finally { clearTimeout(t); }
}

function render() {
  if (!view) return;
  const fit = $("state").parentElement.clientWidth;
  const p = view.presence;
  const nowS = Math.floor(Date.now() / 1000);
  const online = p.status === "online";
  draw($("state"), online ? "ONLINE" : "OFFLINE", { rows: 11, fit: Math.round(fit * 0.7), on: online ? "#62d26f" : "#e5483a", off: OFF });
  $("state-label").textContent = online ? `the box, last heartbeat ${clock(nowS - p.lastSeen)} ago` : p.lastSeen ? `the box, silent since ${istStamp(p.lastSeen)}` : "the box";
  document.body.dataset.verdict = online ? "COVERED" : "STALLED";
  const price = quote?.payment?.amountTinybar;
  draw($("price"), price ? hbar(BigInt(price), 4) : "----", { rows: 11, fit: Math.round(fit * 0.6), on: "#f0a030", off: OFF });
  $("plain").textContent = online
    ? `It is answering. The price is set in US cents from Hedera's exchange-rate contract${quote?.rescue && Number(quote.rescue.discountBps) > 0 ? `, with a ${Number(quote.rescue.discountBps) / 100}% rescue discount because the reserve is short of the next coupon` : ""}. Its status comes from its own heartbeat on the ledger, not from this page asking it.`
    : `The box is not answering. A box that is down cannot say so, so this comes from its heartbeat on the ledger stopping. Coupons do not need it to be on: they are paid from the reserve.`;
  $("led").className = `led ${online ? "green" : "red"}`;
  const st = view.settlement;
  $("slot-text").textContent = `${view.revenue.length} paid calls and ${view.batches.length} signed batches in the latest messages${st ? ` · ${st.pendingReceipts} waiting to settle` : ""}`;

  const rows = [el("h2", "", "Batches the chip signed")];
  view.batches.slice(0, 8).forEach((b) => rows.push(lineRow(`#${b.nonce}  ${b.receipts} paid call${b.receipts === 1 ? "" : "s"}`, `${hbar(b.totalTinybar)} HBAR`, istTime(b.at))));
  if (!view.batches.length) rows.push(el("p", "faint", "none in the latest messages"));
  rows.push(el("h2", "spaced", "Paid calls"));
  view.revenue.slice(0, 14).forEach((x) => rows.push(lineRow(shortId(x.payer), `${hbar(x.amountTinybar, 4)} HBAR`, istTime(x.at))));
  rows.push(el("p", "small", `${view.distinctPayers} distinct payers among these. Most are accounts I funded, including the wash-payment test; the lender agents see that on the mirror node and say so.`));
  rows.push(el("h2", "spaced", "What the box paid for"));
  if (!view.costs.length) rows.push(el("p", "faint", "nothing in the latest messages"));
  view.costs.slice(0, 4).forEach((x) => rows.push(lineRow(x.counterparty, `${x.amount} units of ${x.asset}`, istTime(x.at))));
  const topic = el("a", "", `ledger topic ${CONFIG.topic}`);
  topic.href = `https://hashscan.io/testnet/topic/${CONFIG.topic}`;
  topic.target = "_blank";
  topic.rel = "noopener";
  const foot = el("p", "small");
  foot.append(el("span", "", "All of this is read from the box's "), topic, el("span", "", "."));
  rows.push(foot);
  $("feed").replaceChildren(...rows);
}

function lineRow(k, v, t) {
  const p = el("p", "line-row");
  p.append(el("span", "", k), el("span", "faint", t), el("b", "", v));
  return p;
}

$("cmd").textContent = `# with any x402 client for Hedera (for example @x402/fetch + @x402/hedera)\nPOST ${CONFIG.box}/v1/complete\n{"prompt": "hello", "max_tokens": 24}\n\n# the price and pay-to account\nGET ${CONFIG.box}/info`;

async function load() {
  try {
    const [chain, events] = await Promise.all([readChain(fetch), readTopic(fetch), loadQuote()]);
    view = deriveView(chain, events, quote, Math.floor(Date.now() / 1000));
    render();
  } catch (e) {
    $("led").className = "led red";
    $("slot-text").textContent = `cannot read the ledger: ${e.message}`;
  }
}
load();
setInterval(load, 20000);
setInterval(render, 1000);
window.addEventListener("resize", render);
void txLink;
