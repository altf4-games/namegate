import { Sign, TONE, type Tone } from "../ui/led";
import { Ask, Say, Fold, Caveat, Num, Tx, Addr, Loading, Failed } from "../ui/bits";
import { useLoad, useNow } from "../lib/useLoad";
import { CONFIG, readChain, readSchedule, readQuote, hbar, istTime, istStamp, clock, big } from "../lib/data";

const TONE_OF: Record<string, Tone> = { MATURED: "saffron", COVERED: "saffron", SHORT: "sand", "NOT STARTED": "sand", SWEEP: "vermilion", STALLED: "vermilion", STOPPED: "vermilion" };

type Tick = { index: number; atS: number; due: bigint; paid: bigint; shortfall: bigint; status: "paid" | "partial" | "missed"; lateS: number | null; tx: string };

/** The bond's life on one line: each coupon a box outlined at what was due and filled up to what was paid. */
function CouponLine({ ticks, startS, endS, arrears }: { ticks: Tick[]; startS: number; endS: number; arrears: { atS: number; paid: bigint; tx: string }[] }) {
  const W = 1000, H = 300, base = 210, x0 = 40, x1 = 960;
  const maxDue = ticks.reduce((m, t) => (t.due > m ? t.due : m), 1n);
  const span = Math.max(1, endS - startS);
  const x = (s: number) => x0 + ((s - startS) / span) * (x1 - x0);
  const hOf = (v: bigint) => (Number(v) / Number(maxDue)) * 150;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${ticks.length} coupons on a time line`}>
      <rect x={x0 - 30} y={base} width={x1 - x0 + 60} height={9} fill={TONE.saffron} filter="url(#spray-s)" />
      <text x={x0 - 30} y={base + 40} className="mono" fontSize={13} fill={TONE.dust}>start {istTime(startS)}</text>
      {ticks.map((t) => {
        const cx = x(t.atS);
        const hd = hOf(t.due), hp = hOf(t.paid);
        const col = t.status === "missed" ? TONE.vermilion : TONE.saffron;
        return (
          <g key={t.index}>
            <rect x={cx - 34} y={base - hd} width={68} height={hd} fill="none" stroke={t.status === "missed" ? TONE.vermilion : TONE.rust} strokeWidth={2} strokeDasharray="6 4" />
            {hp > 0 && <rect x={cx - 34} y={base - hp} width={68} height={hp} fill={col} filter="url(#spray-s)" />}
            <text x={cx} y={base - hd - 14} textAnchor="middle" fontSize={30} fontWeight={850} fill={col} fontFamily='ui-monospace, "SF Mono", Menlo, monospace' filter="url(#spray-s)">
              {t.status === "paid" ? "PAID" : t.status === "missed" ? "MISSED" : "PART"}
            </text>
            <text x={cx} y={base + 34} textAnchor="middle" fontSize={22} fontWeight={800} fill={TONE.sand} fontFamily='ui-monospace, "SF Mono", Menlo, monospace'>{t.index + 1}</text>
            <text x={cx} y={base + 54} textAnchor="middle" className="mono" fontSize={12.5} fill={TONE.dust}>{istTime(t.atS).replace(" IST", "")}</text>
            <text x={cx} y={base + 72} textAnchor="middle" className="mono" fontSize={12.5} fill={TONE.sand}>{hbar(t.paid, 2)}/{hbar(t.due, 2)}</text>
          </g>
        );
      })}
      {arrears.length > 0 && (() => {
        const cx = Math.min(x1 + 10, x(arrears[arrears.length - 1].atS));
        return (
          <g>
            <circle cx={cx} cy={base + 4} r={11} fill={TONE.saffron} filter="url(#spray-s)" />
            <text x={cx + 14} y={base + 34} textAnchor="end" fontSize={15} fontWeight={800} fill={TONE.saffron} fontFamily='ui-monospace, "SF Mono", Menlo, monospace'>ARREARS</text>
            <text x={cx + 14} y={base + 52} textAnchor="end" fontSize={15} fontWeight={800} fill={TONE.saffron} fontFamily='ui-monospace, "SF Mono", Menlo, monospace'>CLEARED</text>
          </g>
        );
      })()}
    </svg>
  );
}

export function CouponPage() {
  const now = useNow();
  const chain = useLoad(() => readChain(fetch), 15000);
  const sched = useLoad(() => readSchedule(fetch, CONFIG.mirror, CONFIG.servicer), 60000);
  const quote = useLoad(readQuote, 30000);
  const c = chain.data as any;
  const s = sched.data as any;
  if (!c) return chain.error ? <Failed what="the servicer" error={chain.error} /> : <Loading what="the servicer" />;

  const matured = c.couponCount > 0n && c.couponsDone >= c.couponCount;
  const verdict = matured ? "MATURED" : !c.running ? (c.couponsDone === 0n ? "NOT STARTED" : "STOPPED") : c.stalled ? "STALLED" : c.sweep ? "SWEEP" : c.reserve >= c.target ? "COVERED" : "SHORT";
  const left = c.running ? Number(c.nextCouponAt) - now : null;
  const paidTotal: bigint = big(c.totalToDistributor);
  const ticks: Tick[] = s?.ticks ?? [];
  const startS = s?.started?.atS ?? (ticks[0]?.atS ?? now) - 1800;
  const endS = Math.max(...[...ticks.map((t) => t.atS), ...(s?.arrearsSettled ?? []).map((a: any) => a.atS)], startS + 1) + 300;
  const rescue = quote.data?.rescue;

  return (
    <div className="flex flex-col gap-8">
      <section className="grid gap-6 lg:grid-cols-[1.25fr_1fr] lg:items-end">
        <div className="flex flex-col gap-3">
          <Ask>Did the box pay its lenders?</Ask>
          <Sign text={verdict} tone={TONE_OF[verdict] ?? "sand"} className="h-[17vh] min-h-[90px]" />
        </div>
        <div className="flex flex-col gap-2 lg:items-end lg:text-right">
          {left !== null ? (
            <>
              <span className="text-[12px] uppercase tracking-[0.14em] text-dust">{left < 0 ? "coupon overdue by" : "next coupon in"}</span>
              <span className="font-mono text-[48px] leading-none text-sand">{clock(Math.abs(left))}</span>
            </>
          ) : (
            <>
              <span className="text-[12px] uppercase tracking-[0.14em] text-dust">paid to the bondholders</span>
              <Num v={hbar(paidTotal, 2)} unit="HBAR" className="text-[48px] leading-none text-sand" />
              <span className="font-mono text-[13px] text-dust">{String(c.couponsDone)} of {String(c.couponCount)} coupons</span>
            </>
          )}
        </div>
      </section>

      <Say>Every paid call to the box went into a reserve first. Each coupon was paid from that reserve by the contract itself, on time, with or without the box switched on.</Say>

      {s ? <CouponLine ticks={ticks} startS={startS} endS={endS} arrears={s.arrearsSettled ?? []} /> : sched.error ? <Failed what="the coupon chain" error={sched.error} /> : <Loading what="the coupon chain" />}

      {c.running && (
        <section className="flex flex-col gap-2">
          <span className="text-[12px] uppercase tracking-[0.14em] text-dust">reserve against the next coupon</span>
          <div className="relative h-10 w-full border-2 border-dashed border-rust">
            <div className="h-full" style={{ width: `${Math.min(100, (Number(c.reserve) / Math.max(1, Number(c.target))) * 100)}%`, background: TONE.saffron, filter: "url(#spray-s)" }} />
          </div>
          <span className="font-mono text-[13px]">{hbar(c.reserve)} of {hbar(c.target)} HBAR{rescue && Number(rescue.discountBps) > 0 ? ` · rescue discount ${Number(rescue.discountBps) / 100}% on every call until it is covered` : ""}</span>
        </section>
      )}

      <Caveat>Coupon 3 was missed on purpose, to show what the contract does with an empty reserve: it pays what it has, carries the rest as arrears, sends all revenue to the lenders, and still schedules the next coupon. All the revenue that filled the reserve came from accounts I control.</Caveat>

      <div>
        <Fold title="The exact numbers">
          <ul className="grid gap-1 md:grid-cols-2">
            <li>reserve now: {hbar(c.reserve)} HBAR</li>
            <li>arrears: {hbar(c.arrears)} HBAR</li>
            <li>credited from chip-signed batches: {hbar(c.totalCredited)} HBAR</li>
            <li>paid to the bondholders' distributor: {hbar(c.totalToDistributor)} HBAR</li>
            <li>owed to the box's operator: {hbar(c.operatorOwed)} HBAR</li>
            <li>period: {String(c.period)} s, {String(c.couponCount)} coupons of {hbar(c.couponDue)} HBAR</li>
            <li>price per call now: {quote.data ? `${hbar(BigInt(quote.data.payment.amountTinybar))} HBAR` : "the box did not answer"}</li>
            <li>chip pledged to this bond: {c.chipPledged ? `yes, certificate verified ${istStamp(c.chipVerifiedAt)}` : "no"}</li>
          </ul>
          <p className="mt-2">servicer <Addr id={CONFIG.servicer} /></p>
        </Fold>
        <Fold title="Each coupon's transaction">
          <ul className="grid gap-1">
            {ticks.map((t) => (
              <li key={t.index}>coupon {t.index + 1} · {istStamp(t.atS)} · paid {hbar(t.paid)} of {hbar(t.due)} HBAR · <Tx hash={t.tx} /></li>
            ))}
            {(s?.arrearsSettled ?? []).map((a: any) => (
              <li key={a.tx}>settleArrears · {istStamp(a.atS)} · paid {hbar(a.paid)} HBAR, {hbar(a.remaining)} left · <Tx hash={a.tx} /></li>
            ))}
          </ul>
        </Fold>
      </div>
    </div>
  );
}
