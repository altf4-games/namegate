import { mountShell, el, txLink } from "./shell.js";
import { draw } from "./dots.js";
import { CONFIG, hbar, istStamp } from "./model.js";
import { replayTopic, preload, decodeFacts } from "./replay.js";

const $ = (id) => document.getElementById(id);
const OFF = "#202523";
const AGENTS = [
  { name: "lendera", topic: "0.0.11726893", ens: "lendera.namegate.eth", id: 250 },
  { name: "lenderb", topic: "0.0.11726928", ens: "lenderb.namegate.eth", id: 249 },
];

mountShell("agents");

const results = new Map();
let current = AGENTS[0].name;

const tsS = (t) => Number(String(t).split(".")[0]);
const perToken = (q96, unit = 1_000_000n) => (BigInt(q96) * unit + (1n << 95n)) >> 96n;

function factsOf(rec) {
  try { return JSON.parse(decodeFacts(rec.body)); } catch { return null; }
}

function cycleCard(c, agent) {
  const card = el("article", "tape cycle");
  const d = c.decision.body.decision;
  const o = c.outcome.body;
  const f = factsOf(c.facts);
  const failed = c.checks.filter((x) => !x.ok).length;
  const unaware = String(c.decision.body.promptVersion ?? "").endsWith("-unaware");

  const head = el("p", "bid-head");
  head.append(el("span", `led ${failed ? "red" : "green"}`), el("b", "", `${agent.name}: ${d ? d.action : "no valid answer"}`), el("span", "faint", istStamp(tsS(c.decision.consensusTimestamp))), el("span", "faint", c.decision.body.promptVersion ?? ""));
  card.append(head);

  if (f) {
    const a = f.auction ?? {};
    const rev = f.revenue ?? {};
    const payers = Object.keys(rev.totalsByPayer ?? {}).length;
    const clearing = a.pricesPerTokenTinybar?.clearing ?? (a.clearingPriceQ96 ? String(perToken(a.clearingPriceQ96)) : null);
    card.append(el("p", "bid-sub", `It saw: ${rev.receiptCount ?? rev.receipts?.length ?? "?"} receipts from ${payers} payer${payers === 1 ? "" : "s"}; clearing price ${clearing ? hbar(BigInt(clearing), 3) : "?"} HBAR per token${f.mandate ? `; its mandate ${hbar(BigInt(f.mandate.onChainMirror?.maxPricePerToken ?? 0), 2)} HBAR per token, ${hbar(BigInt(f.mandate.onChainMirror?.maxExposure ?? 0), 2)} HBAR in all${unaware ? " (logged, but hidden from the model: a labelled test that the hook, not the agent, enforces it)" : ""}` : ""}${f.borrower?.chip ? `; chip pledged to this bond: ${f.borrower.chip.pledgedToThisServicer ? "yes" : "no"}` : ""}.`));
  }
  if (d) {
    if (d.action === "bid") card.append(el("p", "bid-sub", `It asked for: at most ${hbar(BigInt(d.maxPricePerToken), 3)} HBAR per token, ${hbar(BigInt(d.amountTinybar), 3)} HBAR in all.`));
    const indep = d.payerAssessments.filter((x) => x.independent).length;
    card.append(el("p", "bid-sub", `It called ${indep} of ${d.payerAssessments.length} payers independent.`));
    const q = el("blockquote", "reason", d.reasoning);
    card.append(q);
  } else if (c.decision.body.error) card.append(el("p", "bid-sub", c.decision.body.error));

  const out = el("p", "bid-sub");
  out.append(el("b", "", `Outcome: ${o.result}`), el("span", "", o.why ? ` (${o.why})` : o.bid?.revert ? ` (${o.bid.revert})` : ""), el("span", "", " "));
  if (c.bidTx) out.append(txLink(c.bidTx, "bid tx"));
  card.append(out);

  const checks = el("ul", "checks");
  for (const x of c.checks) {
    const li = el("li", x.ok ? "ok" : "bad");
    li.append(el("span", `led ${x.ok ? "green" : "red"}`), el("span", "", x.name));
    checks.append(li);
  }
  card.append(checks);
  const links = el("p", "small");
  const topicLink = el("a", "", `HCS topic ${agent.topic}, messages #${c.facts.firstSequence}, #${c.decision.firstSequence}, #${c.outcome.firstSequence}`);
  topicLink.href = `https://hashscan.io/testnet/topic/${agent.topic}`;
  topicLink.rel = "noopener";
  topicLink.target = "_blank";
  links.append(topicLink);
  card.append(links);
  return card;
}

function render() {
  const agent = AGENTS.find((a) => a.name === current);
  const r = results.get(current);
  const box = $("cycles");
  if (!r) { box.replaceChildren(el("p", "faint", "replaying")); return; }
  box.replaceChildren(...r.cycles.slice().reverse().map((c) => cycleCard(c, agent)));
  [...$("pick").children].forEach((b) => b.setAttribute("aria-selected", String(b.dataset.name === current)));
}

function renderScore() {
  const all = [...results.values()].flatMap((r) => r.cycles.flatMap((c) => c.checks));
  const ok = all.filter((x) => x.ok).length;
  const fit = $("score").parentElement.clientWidth;
  const color = ok === all.length ? "#62d26f" : "#e5483a";
  draw($("score"), `${ok}/${all.length}`, { rows: 11, fit: Math.round(fit * 0.6), on: color, off: OFF });
  document.body.dataset.verdict = ok === all.length ? "COVERED" : "STALLED";
  const cycles = [...results.values()].reduce((n, r) => n + r.cycles.length, 0);
  $("plain").textContent = `Each lender agent posts the facts it was shown and its model's decision to its own Hedera topic, and both reach consensus before it bids. Your browser just fetched ${cycles} cycles from the mirror node and re-ran every check: the facts hash, the prompt rebuilt from the facts, the decision parsed from the model's raw answer, the bid recomputed from the decision, and the order of facts, decision and bid on the ledger. Both lenders run on a timer on the borrower's own machine, every 30 minutes (lendera on the hour and half hour, lenderb a quarter past); their keys sit in that box's files, and each pays for its model call from its own account. That puts the lenders on the same box as the borrower, which is a weakness, not a feature: an independent lender would run elsewhere.`;
  $("led").className = `led ${ok === all.length ? "green" : "red"}`;
  $("slot-text").textContent = `${cycles} decision cycles · ${ok} of ${all.length} checks pass`;
}

AGENTS.forEach((a) => {
  const b = el("button", "", `${a.name} · ERC-8004 #${a.id}`);
  b.type = "button";
  b.dataset.name = a.name;
  b.setAttribute("role", "tab");
  b.addEventListener("click", () => { current = a.name; render(); });
  $("pick").append(b);
});
$("howto").textContent = "The same checks run from a terminal with npm run box:verify -- a (or b). What they cannot show: that the model's answer came from that model (only the payment for it is on the ledger), or that the model judged well. It often did not.";

for (const a of AGENTS) {
  try {
    results.set(a.name, await replayTopic(fetch, CONFIG.mirror, a.topic, { preload }));
  } catch (e) {
    results.set(a.name, { cycles: [], problems: [e.message] });
  }
  renderScore();
  render();
}
window.addEventListener("resize", renderScore);
