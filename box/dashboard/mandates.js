import { mountShell, el, txLink, addrLink } from "./shell.js";
import { draw } from "./dots.js";
import { hbar, istStamp } from "./model.js";
import { readMandates, readMandateRefusals, ENS } from "./mandateModel.js";
import { reasonWords, AUCTION } from "./auctionModel.js";

const $ = (id) => document.getElementById(id);
const OFF = "#202523";
mountShell("mandates");

function drawSign() {
  const fit = $("who").parentElement.clientWidth;
  draw($("who"), "THE HUMAN", { rows: 11, fit: Math.round(fit * 0.8), on: "#f0a030", off: OFF });
}
drawSign();
window.addEventListener("resize", drawSign);

function agentCard(m) {
  const card = el("article", "tape");
  const h = el("p", "bid-head");
  h.append(el("span", `led ${m.inSync ? "green" : "amber"}`), el("b", "", m.ensName), el("span", "faint", m.inSync ? "ENS and Hedera agree" : "a change is on its way over CCIP"));
  card.append(h);
  const t = el("table", "pair");
  const row = (k, a, b) => { const tr = el("tr"); tr.append(el("th", "", k), el("td", "", a), el("td", "", b)); return tr; };
  t.append(row("", "written on ENS (Sepolia)", "enforced on Hedera"));
  t.append(row("max price per token", `${hbar(BigInt(m.ens.maxPrice || 0), 2)} HBAR`, `${hbar(m.mirror.maxPricePerToken, 2)} HBAR`));
  t.append(row("max committed in all", `${hbar(BigInt(m.ens.maxExposure || 0), 2)} HBAR`, `${hbar(m.mirror.maxExposure, 2)} HBAR`));
  t.append(row("committed so far, standing auction", "", `${hbar(m.mirror.spent, 3)} HBAR`));
  card.append(t);
  const sub = el("p", "bid-sub");
  const res = el("a", "tx", "0x980e…7251");
  res.href = `https://sepolia.etherscan.io/address/${ENS.resolver}`;
  res.rel = "noopener";
  res.target = "_blank";
  sub.append(el("span", "", `Records mandate.max-price and mandate.max-exposure on ${m.ensName}, resolver `), res, el("span", "", " on Sepolia. "));
  card.append(sub);
  return card;
}

function renderRefusals(list) {
  const rows = [el("h2", "", "Bids the hook refused for breaking a mandate")];
  if (!list.length) rows.push(el("p", "faint", "none"));
  for (const r of list) {
    const row = el("div", "bid out");
    const h = el("p", "bid-head");
    h.append(el("span", "led red"), el("b", "", r.name ?? r.owner.slice(0, 8)), el("span", "", `${hbar(r.pricePerToken, 2)} HBAR/token`), el("span", "", `${hbar(r.amount, 3)} HBAR`), el("span", "faint", istStamp(r.atS)));
    const sub = el("p", "bid-sub");
    sub.append(el("span", "", `${reasonWords(r.reason)}. `), txLink(r.hash, "tx"), el("span", "", " · "), addrLink(r.auction, "auction"));
    row.append(h, sub);
    rows.push(row);
  }
  rows.push(el("p", "small", "Each is a real transaction that reverted inside the unmodified Uniswap auction, with the hook's reason. These bids were scripted to show the guardrail; when the agents' models chose their own bids, they stayed inside their caps."));
  $("refusals").replaceChildren(...rows);
}

try {
  const [ms, refusals] = await Promise.all([readMandates(fetch), readMandateRefusals(fetch)]);
  $("agents").replaceChildren(...ms.map(agentCard));
  renderRefusals(refusals);
  const synced = ms.every((m) => m.inSync);
  $("led").className = `led ${synced ? "green" : "amber"}`;
  $("slot-text").textContent = `${ms.length} agents · ${refusals.length} bids refused for breaking a mandate`;
  document.body.dataset.verdict = synced ? "COVERED" : "SHORT";
} catch (e) {
  $("led").className = "led red";
  $("slot-text").textContent = `cannot read: ${e.message}`;
}
void AUCTION;
