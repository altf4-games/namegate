import { Sign, TONE, type Tone } from "../ui/led";
import { Ask, Say, Caveat, Num, Loading, Failed } from "../ui/bits";
import { Page, Paper, PLine, PRule, PH, PFaint, PStamp, PLink, Chart } from "../ui/paper";
import { useLoad, useNow } from "../lib/useLoad";
import { CONFIG, readChain, readSchedule, readQuote, hbar, istTime, istStamp, clock } from "../lib/data";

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
    <Chart><svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${ticks.length} coupons on a time line`}>
      <rect x={x0 - 30} y={base} width={x1 - x0 + 60} height={9} fill={TONE.saffron} filter="url(#spray-s)" />
      <text x={x0 - 30} y={base + 40} className="mono" fontSize={17.6} fill={TONE.dust}>start {istTime(startS)}</text>
      {ticks.map((t) => {
        const cx = x(t.atS);
        const hd = hOf(t.due), hp = hOf(t.paid);
        const col = t.status === "missed" ? TONE.vermilion : TONE.saffron;
        return (
          <g key={t.index}>
            <rect x={cx - 34} y={base - hd} width={68} height={hd} fill="none" stroke={t.status === "missed" ? TONE.vermilion : TONE.rust} strokeWidth={2} strokeDasharray="6 4" />
            {hp > 0 && <rect x={cx - 34} y={base - hp} width={68} height={hp} fill={col} filter="url(#spray-s)" />}
            <text x={cx} y={base - hd - 14} textAnchor="middle" fontSize={34.5} fontWeight={850} fill={col} fontFamily='ui-monospace, "SF Mono", Menlo, monospace' filter="url(#spray-s)">
              {t.status === "paid" ? "PAID" : t.status === "missed" ? "MISSED" : "PART"}
            </text>
            <text x={cx} y={base + 34} textAnchor="middle" fontSize={25.3} fontWeight={800} fill={TONE.sand} fontFamily='ui-monospace, "SF Mono", Menlo, monospace'>{t.index + 1}</text>
            <text x={cx} y={base + 54} textAnchor="middle" className="mono" fontSize={16.9} fill={TONE.dust}>{istTime(t.atS).replace(" IST", "")}</text>
            <text x={cx} y={base + 72} textAnchor="middle" className="mono" fontSize={16.9} fill={TONE.sand}>{hbar(t.paid, 2)}/{hbar(t.due, 2)}</text>
          </g>
        );
      })}
      {arrears.length > 0 && (() => {
        const cx = Math.min(x1 + 10, x(arrears[arrears.length - 1].atS));
        return (
          <g>
            <circle cx={cx} cy={base + 4} r={11} fill={TONE.saffron} filter="url(#spray-s)" />
            <text x={cx + 14} y={base + 34} textAnchor="end" fontSize={20.2} fontWeight={800} fill={TONE.saffron} fontFamily='ui-monospace, "SF Mono", Menlo, monospace'>ARREARS</text>
            <text x={cx + 14} y={base + 52} textAnchor="end" fontSize={20.2} fontWeight={800} fill={TONE.saffron} fontFamily='ui-monospace, "SF Mono", Menlo, monospace'>CLEARED</text>
          </g>
        );
      })()}
    </svg></Chart>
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
  const ticks: Tick[] = s?.ticks ?? [];
  const startS = s?.started?.atS ?? (ticks[0]?.atS ?? now) - 1800;
  const endS = Math.max(...[...ticks.map((t) => t.atS), ...(s?.arrearsSettled ?? []).map((a: any) => a.atS)], startS + 1) + 300;
  const q = quote.data;
  const disc = q?.rescue ? Number(q.rescue.discountBps) / 100 : 0;
  const shortfall = c.target > c.reserve ? c.target - c.reserve : 0n;

  const stage = (
    <>
      <section className="flex flex-col gap-3">
        <Ask>Did the box pay its lenders?</Ask>
        <Sign text={verdict} tone={TONE_OF[verdict] ?? "sand"} className="h-[15vh] min-h-[70px]" />
        <div className="flex flex-wrap items-end gap-x-10 gap-y-2">
          {left !== null ? (
            <span className="flex flex-col"><span className="text-[12px] uppercase tracking-[0.14em] text-dust">{left < 0 ? "coupon overdue by" : "next coupon in"}</span><span className="font-mono text-[40px] leading-none text-sand">{clock(Math.abs(left))}</span></span>
          ) : (
            <span className="flex flex-col"><span className="text-[12px] uppercase tracking-[0.14em] text-dust">paid to the bondholders</span><Num v={hbar(c.totalToDistributor, 2)} unit="HBAR" className="text-[40px] leading-none text-amber" /></span>
          )}
          <span className="font-mono text-[13px] text-dust">{String(c.couponsDone)} of {String(c.couponCount)} coupons · {String(Number(c.period) / 60)} min apart</span>
        </div>
      </section>
      <Say>Every paid call to the box went into a reserve first. Each coupon was paid from that reserve by the contract itself, on time, with or without the box switched on.</Say>
      {s ? <CouponLine ticks={ticks} startS={startS} endS={endS} arrears={s.arrearsSettled ?? []} /> : sched.error ? <Failed what="the coupon chain" error={sched.error} /> : <Loading what="the coupon chain" />}
      {c.running && (
        <section className="flex flex-col gap-2">
          <span className="text-[12px] uppercase tracking-[0.14em] text-dust">reserve against the next coupon</span>
          <div className="grid gap-[3px]" style={{ gridTemplateColumns: "repeat(40, minmax(0, 1fr))" }} role="img" aria-label={`reserve ${hbar(c.reserve)} of ${hbar(c.target)} HBAR`}>
            {Array.from({ length: 40 }, (_, i) => <i key={i} className={`block aspect-[1/1.7] ${i < Math.min(40, Math.floor((Number(c.reserve) / Math.max(1, Number(c.target))) * 40)) ? "bg-saffron" : "bg-[#202523]"} ${i === 39 ? "outline outline-2 outline-offset-1 outline-sand" : ""}`} />)}
          </div>
        </section>
      )}
      <Caveat>Coupon 3 was missed on purpose, to show what the contract does with an empty reserve: it pays what it has, carries the rest as arrears, sends all revenue to the lenders, and still schedules the next coupon. All the revenue that filled the reserve came from accounts I control.</Caveat>
    </>
  );

  const paper = (
    <Paper slot={`servicer read ${istTime(now)}`} led={verdict === "MATURED" || verdict === "COVERED" ? "green" : verdict === "SHORT" ? "amber" : "red"} title="Coupon receipt" sub={<>bond serviced by <PLink addr={CONFIG.servicer}>{CONFIG.servicer.slice(0, 10)}…</PLink></>}>
      <PRule />
      <PH>The bond</PH>
      <PLine k="coupons paid" v={`${String(c.couponsDone)} of ${String(c.couponCount)}`} />
      <PLine k="each coupon" v={`${hbar(c.couponDue)} HBAR`} />
      <PLine k="to bondholders" v={`${hbar(c.totalToDistributor)} HBAR`} cls="text-[15px] sm:text-[17px] font-extrabold" />
      <PLine k="arrears" v={`${hbar(c.arrears)} HBAR`} />
      {c.running && <PLine k="next coupon" v={istStamp(Number(c.nextCouponAt))} />}
      <PRule />
      <PH>The reserve</PH>
      <PLine k="holds" v={`${hbar(c.reserve)} HBAR`} />
      {c.running && <PLine k={shortfall > 0n ? "still short" : "covered"} v={shortfall > 0n ? `${hbar(shortfall)} HBAR` : "yes"} />}
      <PLine k="credited from signed batches" v={`${hbar(c.totalCredited)}`} />
      <PLine k="owed to the box's operator" v={`${hbar(c.operatorOwed)}`} />
      <PRule />
      <PH>What a call costs now</PH>
      <PLine k="price per call" v={q ? `${hbar(BigInt(q.payment.amountTinybar))} HBAR` : "box did not answer"} />
      <PLine k="rescue discount" v={disc > 0 ? <PStamp>{disc}% OFF</PStamp> : "none"} cls={disc > 0 ? "" : "text-[#80847a]"} />
      <PRule />
      <PH>Each coupon</PH>
      {ticks.map((t) => <PLine key={t.index} k={<>#{t.index + 1} {istTime(t.atS).replace(" IST", "")} <PLink tx={t.tx} /></>} v={t.status === "missed" ? <PStamp>MISSED</PStamp> : `${hbar(t.paid, 2)}/${hbar(t.due, 2)}`} />)}
      {(s?.arrearsSettled ?? []).length > 0 && <PLine k={<>arrears settled late <PLink tx={s.arrearsSettled[s.arrearsSettled.length - 1].tx} /></>} v={hbar(s.arrearsSettled.reduce((x: bigint, a: any) => x + a.paid, 0n), 2)} />}
      <PFaint>Times IST. All amounts HBAR.</PFaint>
    </Paper>
  );
  return <Page stage={stage} paper={paper} />;
}
