import { Sign, TONE } from "../ui/led";
import { Ask, Say, Fold, Caveat, Tx, Addr, Loading, Failed } from "../ui/bits";
import { useLoad } from "../lib/useLoad";
import { CONFIG, readSchedule, istTime, istStamp, hbar } from "../lib/data";

const accountOf = (evm: string | null) => (evm && /^0x0{24}/.test(evm) ? `0.0.${BigInt(evm)}` : evm ?? "?");
const STENCIL = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

/** Each call scheduled the next: an arc from the call that made the schedule to the second it ran. */
function Chain({ s }: { s: any }) {
  const W = 1000, H = 270, base = 160, x0 = 60, x1 = 940;
  const pts: { atS: number; label: string; late: number | null; tx: string; paid?: bigint; status?: string }[] = [];
  if (s.started) pts.push({ atS: s.started.atS, label: "start()", late: null, tx: s.started.tx });
  for (const t of s.ticks) pts.push({ atS: t.atS, label: `coupon ${t.index + 1}`, late: t.lateS, tx: t.tx, paid: t.paid, status: t.status });
  const a = pts[0]?.atS ?? 0, b = pts[pts.length - 1]?.atS ?? 1;
  const x = (t: number) => x0 + ((t - a) / Math.max(1, b - a)) * (x1 - x0);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="the coupon chain: each scheduled call scheduled the next">
      <rect x={20} y={base} width={960} height={9} fill={TONE.saffron} filter="url(#spray-s)" />
      {pts.slice(1).map((p, i) => {
        const xa = x(pts[i].atS), xb = x(p.atS), mid = (xa + xb) / 2, top = base - 130;
        return (
          <g key={p.tx}>
            <path d={`M ${xa} ${base} C ${xa} ${top}, ${xb} ${top}, ${xb} ${base - 6}`} fill="none" stroke={TONE.sand} strokeWidth={2.5} strokeDasharray="2 7" strokeLinecap="round" />
            <path d={`M ${xb - 7} ${base - 18} L ${xb} ${base - 5} L ${xb + 7} ${base - 18}`} fill="none" stroke={TONE.sand} strokeWidth={2.5} />
            <text x={mid} y={top + 30} textAnchor="middle" className="mono" fontSize={12.5} fill={TONE.dust}>scheduled for {istTime(p.atS - (p.late ?? 0)).replace(" IST", "")}</text>
          </g>
        );
      })}
      {pts.map((p) => {
        const cx = x(p.atS);
        const col = p.status === "missed" ? TONE.vermilion : TONE.saffron;
        return (
          <g key={`n${p.tx}`}>
            <circle cx={cx} cy={base + 4} r={13} fill={p.late === null ? TONE.sand : col} filter="url(#spray-s)" />
            <text x={cx} y={base + 40} textAnchor="middle" fontSize={20} fontWeight={800} fill={TONE.sand} fontFamily={STENCIL}>{p.label.toUpperCase()}</text>
            <text x={cx} y={base + 60} textAnchor="middle" className="mono" fontSize={12.5} fill={TONE.dust}>{istTime(p.atS).replace(" IST", "")}</text>
            {p.late !== null && (
              <text x={cx} y={base + 90} textAnchor="middle" fontSize={26} fontWeight={850} fill={p.late === 0 ? TONE.saffron : TONE.vermilion} fontFamily={STENCIL} filter="url(#spray-s)">
                {p.late === 0 ? "0 S LATE" : `${p.late} S LATE`}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function SchedulePage() {
  const sched = useLoad(() => readSchedule(fetch, CONFIG.mirror, CONFIG.servicer), 60000);
  const s = sched.data as any;
  const onTime = s ? s.ticks.filter((t: any) => t.lateS === 0).length : 0;
  const payer = s?.ticks?.[0]?.ranBy ?? null;
  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <Ask>Who pressed pay?</Ask>
        <Sign text="NO ONE" className="h-[19vh] min-h-[100px]" />
      </section>
      <Say>The servicer contract scheduled each coupon call for itself on Hedera (HIP-1215), and each call scheduled the next. No keeper, no server, no cron job.</Say>
      {s ? (
        <>
          <Chain s={s} />
          <div className="flex flex-wrap gap-x-12 gap-y-3 font-mono text-[15px]">
            <span><b className="text-saffron">{onTime} of {s.ticks.length}</b> ran in the second they were scheduled for</span>
            <span><b className="text-saffron">{s.scheduleFailures}</b> failed schedulings</span>
            <span>sent by <Addr id={accountOf(payer)} />, the fee vault</span>
          </div>
        </>
      ) : sched.error ? <Failed what="the servicer's events" error={sched.error} /> : <Loading what="the servicer's events" />}
      <Caveat>A scheduled call that reverts ends the chain on Hedera: no retry, no next tick. So the coupon function never reverts on a short reserve; it pays what it has and schedules the next call anyway. Coupon 3 shows that branch.</Caveat>
      {s && (
        <Fold title="The calls, with transactions">
          <ul className="grid gap-1">
            {s.started && <li>start() · {istStamp(s.started.atS)} · first coupon scheduled for {istTime(s.started.expiry)} · <Tx hash={s.started.tx} /></li>}
            {s.ticks.map((t: any) => (
              <li key={t.tx}>coupon {t.index + 1} · ran {istStamp(t.atS)}{t.lateS !== null ? `, ${t.lateS} s after its scheduled second` : ""} · paid {hbar(t.paid)} of {hbar(t.due)} HBAR · sent by {accountOf(t.ranBy)} · <Tx hash={t.tx} /></li>
            ))}
            {s.matured && <li>matured · {istStamp(s.matured.atS)} · the last call scheduled nothing more</li>}
          </ul>
        </Fold>
      )}
    </div>
  );
}
