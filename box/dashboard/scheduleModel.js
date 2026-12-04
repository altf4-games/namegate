// The coupon chain as the servicer's own events tell it: when each tick was scheduled, when it ran, who paid for running it,
// what was due and what was paid. No DOM here.
import { EVENTS } from "./selectors.js";

const hex = (s) => String(s ?? "").replace(/^0x/, "").toLowerCase();
const words = (data) => (hex(data).match(/.{64}/g) ?? []).map((w) => BigInt("0x" + w));
const tsS = (t) => Number(String(t).split(".")[0]);

// The mirror node filters by topic only inside a timestamp range with both ends (and at most a few days wide).
const SINCE_S = 1796300000; // before the servicer was deployed (Fri 4 Dec 2026, 13:43 IST)

async function logs(fetchFn, mirror, address, topic0, pages = 3) {
  const out = [];
  // The chain ran on 4 Dec and matured that evening; a fixed six-day window covers it and stays inside the node's limit.
  const until = SINCE_S + 6 * 86_400;
  let url = `${mirror}/api/v1/contracts/${address}/results/logs?order=asc&limit=100&topic0=${topic0}&timestamp=gte:${SINCE_S}&timestamp=lte:${until}`;
  for (let i = 0; i < pages && url; i++) {
    const r = await fetchFn(url);
    if (!r.ok) throw new Error(`mirror logs ${r.status}`);
    const j = await r.json();
    out.push(...(j.logs ?? []));
    url = j.links?.next ? `${mirror}${j.links.next}` : null;
  }
  return out;
}

/** Joins the events into ticks: each CouponPaid with the Scheduled event that announced it and the account that paid to run it. */
export function ticksOf({ paid, scheduled, matured, arrears, failed }, payerOf = {}) {
  const sched = scheduled.map((l) => ({ atS: tsS(l.timestamp), expiry: Number(words(l.data)[0]), tx: l.transaction_hash }));
  const ticks = paid.map((l) => {
    const [due, amount, shortfall] = words(l.data);
    const index = Number(BigInt("0x" + hex(l.topics?.[1] ?? "0")));
    const atS = tsS(l.timestamp);
    const announced = sched.filter((s) => s.atS < atS).at(-1) ?? null;
    return {
      index,
      atS,
      due,
      paid: amount,
      shortfall,
      status: shortfall === 0n ? "paid" : amount === 0n ? "missed" : "partial",
      scheduledFor: announced?.expiry ?? null,
      scheduledInTx: announced?.tx ?? null,
      lateS: announced ? atS - announced.expiry : null,
      tx: l.transaction_hash,
      ranBy: payerOf[l.transaction_hash] ?? null,
    };
  });
  return {
    started: sched[0] ?? null,
    ticks,
    matured: matured[0] ? { atS: tsS(matured[0].timestamp), tx: matured[0].transaction_hash } : null,
    arrearsSettled: arrears.map((l) => { const [p, rem] = words(l.data); return { atS: tsS(l.timestamp), paid: p, remaining: rem, tx: l.transaction_hash }; }),
    scheduleFailures: failed.length,
  };
}

export async function readSchedule(fetchFn, mirror, servicer) {
  const [paid, scheduled, matured, arrears, failed] = await Promise.all(
    ["CouponPaid", "Scheduled", "Matured", "ArrearsSettled", "ScheduleFailed"].map((n) => logs(fetchFn, mirror, servicer, EVENTS[n])),
  );
  // Who sent each tick: a scheduled call's sender is its payer (the fee vault), read from the transaction itself.
  const payerOf = {};
  await Promise.all(paid.map(async (l) => {
    const r = await fetchFn(`${mirror}/api/v1/contracts/results/${l.transaction_hash}`);
    if (r.ok) payerOf[l.transaction_hash] = (await r.json()).from ?? null;
  }));
  return ticksOf({ paid, scheduled, matured, arrears, failed }, payerOf);
}
