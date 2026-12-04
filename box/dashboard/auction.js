import { mountShell, el, txLink, addrLink } from "./shell.js";
import { draw } from "./dots.js";
import { hbar, istTime } from "./model.js";
import { AUCTION, readAuctionState, readAttempts, readMandate, reasonWords } from "./auctionModel.js";
import { probeBid, priceToQ96 } from "./probe.js";

const $ = (id) => document.getElementById(id);
const C = { green: "#62d26f", amber: "#f0a030", red: "#e5483a", grey: "#9aa095", ink: "#cfd3cb" };
const OFF = "#202523";
const TINY = 100_000_000;

mountShell("auction");

let st = null;
let attempts = [];
let lastError = null;

const hb2 = (t) => hbar(t, 2);

function renderStage() {
  const fit = $("price").parentElement.clientWidth;
  if (!st) return;
  draw($("price"), hb2(st.clearingPerToken), { rows: 11, fit: Math.round(fit * 0.62), on: C.amber, off: OFF, label: `${hb2(st.clearingPerToken)} HBAR per token` });
  const roomColor = st.room > 0n ? C.green : C.red;
  draw($("room"), hbar(st.room, 2), { rows: 11, fit: Math.round(fit * 0.62), on: roomColor, off: OFF, label: `${hbar(st.room, 3)} HBAR of room` });
  document.body.dataset.verdict = st.room > 0n ? "COVERED" : "STALLED";

  const cells = 40;
  const lit = st.revenueLimit > 0n ? Number((st.totalCommitted * BigInt(cells)) / st.revenueLimit) : cells;
  const g = $("gauge");
  if (g.children.length !== cells) g.replaceChildren(...Array.from({ length: cells }, () => document.createElement("i")));
  [...g.children].forEach((c, i) => { c.className = (i < Math.min(lit, cells) ? "on" : "") + (i === cells - 1 ? " mark" : ""); });
  $("gauge-note").replaceChildren(el("span", "", `committed ${hbar(st.totalCommitted)} HBAR`), el("span", "", `limit ${hbar(st.revenueLimit)} HBAR`));

  $("plain").textContent =
    `Everything lent in this auction, by all bidders together, is capped at ${Number(st.revenueMultipleBps) / 100}% of the revenue the box's chip has signed and the servicer has credited. ` +
    `The cap is read inside the auction at every bid, so each paid call the box settles raises it for the next bid. Nobody updates it.`;
  const blocksLeft = st.endBlock > st.currentBlock ? st.endBlock - st.currentBlock : 0n;
  $("facts").replaceChildren(
    el("span", "", `Uniswap continuous clearing auction, official code unmodified, deployed on Hedera testnet. Phase: ${st.phase}; block ${st.currentBlock}, ends at block ${st.endBlock} (${blocksLeft} blocks, about ${Math.round(Number(blocksLeft) * 2 / 3600)} h). Floor ${hb2(st.floorPerToken)} HBAR per token. Raised so far (at the last checkpoint) ${hbar(st.currencyRaised)} HBAR. `),
    addrLink(AUCTION.auction, "auction"), el("span", "", " · "), addrLink(AUCTION.hook, "revenue hook"), el("span", "", ` · named ${AUCTION.ensName}`),
  );
}

function renderSlot() {
  const led = $("led");
  const t = $("slot-text");
  if (lastError) { led.className = "led red"; t.textContent = `cannot read the auction: ${lastError}`; return; }
  if (!st) return;
  const accepted = attempts.filter((a) => a.ok).length;
  led.className = `led ${st.phase === "open" ? "green" : "amber"}`;
  t.textContent = `auction ${st.phase} · ${accepted} bids in · ${attempts.length - accepted} bounced`;
}

function renderTape() {
  const tape = $("tape");
  const rows = [el("h2", "", "Every attempt to bid")];
  if (attempts.length === 0) rows.push(el("p", "faint", "no bids yet"));
  for (const a of attempts.slice(0, 40)) {
    const row = el("div", `bid ${a.ok ? "in" : "out"}`);
    const head = el("p", "bid-head");
    head.append(el("span", `led ${a.ok ? "green" : "red"}`), el("b", "", a.name ?? `${a.owner.slice(0, 8)}…`), el("span", "", `${hb2(a.pricePerToken)} HBAR/token`), el("span", "", `${hbar(a.amount, 3)} HBAR`), el("span", "faint", istTime(a.atS)));
    row.append(head);
    const sub = el("p", "bid-sub");
    sub.append(el("span", "", a.ok ? "accepted by the auction and its hook" : reasonWords(a.reason)), el("span", "", " "), txLink(a.hash, "tx"));
    row.append(sub);
    rows.push(row);
  }
  rows.push(el("p", "faint small", "A refused bid never becomes an auction event; it is a failed contract call, listed here from the mirror node with its revert reason."));
  tape.replaceChildren(...rows);
}

// ---- try a bid ----------------------------------------------------------------------------------------------
const sel = $("who");
AUCTION.bidders.forEach((b, i) => { const o = el("option", "", `${b.name}${b.ens ? ` (${b.ens})` : ""}`); o.value = String(i); sel.append(o); });

async function showCaps() {
  const b = AUCTION.bidders[Number(sel.value)];
  const caps = $("caps");
  caps.replaceChildren(el("p", "faint", "reading this bidder's mandate"));
  try {
    const m = await readMandate(fetch, b.evm);
    caps.replaceChildren(
      el("p", "", `${b.name}: ${b.kind}.`),
      el("p", "", m.set ? `Its human's caps: at most ${hb2(m.maxPricePerToken)} HBAR per token, at most ${hbar(m.maxExposure, 2)} HBAR in all; ${hbar(m.spent, 3)} HBAR already committed.` : "No mandate is set: every bid will be refused."),
      el("p", "faint", st ? `Room under the box's revenue limit: ${hbar(st.room, 3)} HBAR. A bid must be above the clearing price, ${hb2(st.clearingPerToken)} HBAR.` : ""),
    );
  } catch (e) {
    caps.replaceChildren(el("p", "faint", `could not read the mandate: ${e.message}`));
  }
}
sel.addEventListener("change", showCaps);

$("try-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (!st) return;
  const b = AUCTION.bidders[Number(sel.value)];
  const perToken = BigInt(Math.round(Number($("p").value) * TINY));
  const amount = BigInt(Math.round(Number($("amt").value) * TINY));
  const fit = $("answer").parentElement.clientWidth;
  $("go").disabled = true;
  $("answer-text").textContent = "asking the auction";
  try {
    const res = await probeBid(fetch, AUCTION.mirror, { auction: AUCTION.auction, from: b.evm, priceQ96: priceToQ96(perToken, st.tickSpacing, AUCTION.tokenUnit), amountTinybar: amount });
    if (res.accepted) {
      draw($("answer"), "ACCEPTED", { rows: 9, fit, on: C.green, off: OFF });
      $("answer-text").textContent = `The auction and its hook would take this bid from ${b.name}. (Simulated: nothing was sent.)`;
    } else {
      draw($("answer"), "REFUSED", { rows: 9, fit: Math.round(fit * 0.9), on: C.red, off: OFF });
      $("answer-text").textContent = `${res.reason.viaHook ? "Refused by the hook" : "Refused by the auction"}: ${reasonWords(res.reason)}.`;
    }
  } catch (e) {
    $("answer-text").textContent = `could not ask: ${e.message}`;
  } finally {
    $("go").disabled = false;
  }
});

async function load() {
  try {
    [st, attempts] = await Promise.all([readAuctionState(fetch), readAttempts(fetch)]);
    lastError = null;
    renderStage();
    renderTape();
  } catch (e) {
    lastError = e.message;
  }
  renderSlot();
}

window.addEventListener("resize", () => st && renderStage());
await load();
showCaps();
setInterval(load, 20000);
