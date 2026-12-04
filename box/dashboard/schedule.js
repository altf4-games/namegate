import { mountShell, el, txLink, addrLink } from "./shell.js";
import { draw } from "./dots.js";
import { CONFIG, hbar, istStamp, istTime } from "./model.js";
import { readSchedule } from "./scheduleModel.js";

const $ = (id) => document.getElementById(id);
const OFF = "#202523";
const STATUS = { paid: ["green", "PAID"], partial: ["amber", "PART PAID"], missed: ["red", "MISSED"] };
const accountOf = (evm) => (/^0x0{24}/.test(evm ?? "") ? `0.0.${BigInt(evm)}` : evm);

mountShell("schedule");

function drawSign() {
  const fit = $("nobody").parentElement.clientWidth;
  draw($("nobody"), "NO ONE", { rows: 11, fit: Math.round(fit * 0.6), on: "#f0a030", off: OFF, label: "no one" });
}

function render(s) {
  drawSign();
  const n = s.ticks.length;
  const onTime = s.ticks.filter((t) => t.lateS === 0).length;
  $("plain").textContent = `Each coupon was paid by a call the servicer contract scheduled for itself through Hedera's schedule service (HIP-1215). Each tick paid what the reserve held and scheduled the next one; a separate fee vault paid for running them. ${onTime} of ${n} ticks ran in the second they were scheduled for. No keeper, no server, no person pressed anything.`;
  const paidTotal = s.ticks.reduce((x, t) => x + t.paid, 0n) + s.arrearsSettled.reduce((x, a) => x + a.paid, 0n);
  $("facts").replaceChildren(el("span", "", `Started ${s.started ? istStamp(s.started.atS) : "?"}; ${n} coupons; ${hbar(paidTotal)} HBAR paid to the bondholders' distributor in all; ${s.scheduleFailures} failed schedulings. `), addrLink(CONFIG.servicer, "servicer contract"));
  document.body.dataset.verdict = s.matured ? "MATURED" : "SHORT";
  $("led").className = `led ${s.matured ? "green" : "amber"}`;
  $("slot-text").textContent = s.matured ? `matured ${istStamp(s.matured.atS)}` : "coupon chain running";

  const rows = [el("h2", "", "The coupon chain")];
  if (s.started) {
    const r = el("div", "bid in");
    const h = el("p", "bid-head");
    h.append(el("span", "led"), el("b", "", "start"), el("span", "faint", istTime(s.started.atS)));
    const sub = el("p", "bid-sub");
    sub.append(el("span", "", `start() schedules the first coupon for ${istTime(s.started.expiry)}. `), txLink(s.started.tx, "tx"));
    r.append(h, sub);
    rows.push(r);
  }
  for (const t of s.ticks) {
    const [led, word] = STATUS[t.status];
    const r = el("div", `bid ${t.status === "paid" ? "in" : "out"} tick`);
    const h = el("p", "bid-head");
    h.append(el("span", `led ${led}`), el("b", "", `coupon ${t.index + 1}: ${word}`), el("span", "", `${hbar(t.paid)} of ${hbar(t.due)} HBAR`), el("span", "faint", istTime(t.atS)));
    const sub = el("p", "bid-sub");
    const late = t.lateS === null ? "" : t.lateS === 0 ? "ran in its scheduled second" : `ran ${t.lateS} s after its scheduled second`;
    sub.append(el("span", "", `${late}${t.shortfall > 0n ? `; ${hbar(t.shortfall)} HBAR short, so the arrears carry over and the box's revenue goes entirely to the lenders until they are cleared` : ""}. Sent by ${accountOf(t.ranBy) ?? "?"}, as the mirror node records the scheduled execution. `), txLink(t.tx, "tx"));
    r.append(h, sub);
    rows.push(r);
  }
  if (s.matured) {
    const r = el("div", "bid in");
    const h = el("p", "bid-head");
    h.append(el("span", "led green"), el("b", "", "matured"), el("span", "faint", istTime(s.matured.atS)));
    r.append(h, el("p", "bid-sub", "The last tick scheduled nothing more."));
    rows.push(r);
  }
  if (s.arrearsSettled.length) {
    const last = s.arrearsSettled.at(-1);
    const r = el("div", "bid in");
    const h = el("p", "bid-head");
    h.append(el("span", `led ${last.remaining === 0n ? "green" : "amber"}`), el("b", "", "arrears"), el("span", "faint", `${s.arrearsSettled.length} calls, last ${istTime(last.atS)}`));
    const sub = el("p", "bid-sub");
    sub.append(el("span", "", `After maturity anyone may call settleArrears(); paid calls to the box refilled the reserve and ${hbar(s.arrearsSettled.reduce((x, a) => x + a.paid, 0n))} HBAR of arrears was paid late. Remaining: ${hbar(last.remaining)} HBAR. `), txLink(last.tx, "last tx"));
    r.append(h, sub);
    rows.push(r);
  }
  rows.push(el("p", "small", "Coupon 3 was missed on purpose, to show what the contract does when the reserve is empty: it pays what it has, records the shortfall, switches to the cash sweep, and still schedules the next tick. A scheduled call that reverts would end the chain."));
  $("ticks").replaceChildren(...rows);
}

readSchedule(fetch, CONFIG.mirror, CONFIG.servicer).then(render).catch((e) => {
  $("led").className = "led red";
  $("slot-text").textContent = `cannot read the servicer: ${e.message}`;
});
window.addEventListener("resize", drawSign);
