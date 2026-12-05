import { useEffect, useState } from "react";
import { Sign, TONE } from "../ui/led";
import { Ask, Say, Caveat, Loading, Failed } from "../ui/bits";
import { Page, Paper, PLine, PRule, PH, PFaint, PStamp, PLink, Chart } from "../ui/paper";
import { shortRefusal } from "../ui/refusal";
import { useLoad } from "../lib/useLoad";
import { AUCTION, PAST_AUCTIONS, readAuctionState, readAttempts, readMandate, readPriceHistory, reasonWords, probeBid, priceToQ96, hbar, istTime } from "../lib/data";

const STENCIL = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const TINY = 100_000_000;

/** Everything lent, by everyone, against a wall set by what the chip has signed. */
function Wall({ st, overs }: { st: any; overs: any[] }) {
  const W = 1000, H = 210, y = 130, x0 = 20, x1 = 980;
  const limit = Number(st.revenueLimit), committed = Number(st.totalCommitted);
  const maxV = Math.max(limit, committed, ...overs.map((o) => Number(o.reason?.args?.[0] ?? 0))) * 1.12 || 1;
  const x = (v: number) => x0 + (v / maxV) * (x1 - x0);
  return (
    <Chart min={560}><svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`committed ${hbar(st.totalCommitted)} HBAR against a limit of ${hbar(st.revenueLimit)} HBAR`}>
      <line x1={x0} x2={x1} y1={y} y2={y} stroke={TONE.rust} strokeWidth={2} strokeDasharray="6 5" />
      <rect x={x0} y={y - 16} width={Math.max(0, x(committed) - x0)} height={32} fill={TONE.saffron} filter="url(#spray-s)" />
      <text x={x0} y={y + 46} className="mono" fontSize={17.6} fill={TONE.sand}>lent so far {hbar(st.totalCommitted, 3)} HBAR</text>
      {overs.slice(0, 4).map((o, i) => {
        const want = Number(o.reason?.args?.[0] ?? 0);
        const yy = y - 44 - i * 14;
        return (
          <g key={o.hash}>
            <line x1={x(committed)} x2={Math.min(x(want), x1)} y1={yy} y2={yy} stroke={TONE.vermilion} strokeWidth={2} strokeDasharray="3 4" />
            <path d={`M ${x(limit) - 2} ${yy - 7} l 10 7 l -10 7`} fill="none" stroke={TONE.vermilion} strokeWidth={2.5} />
          </g>
        );
      })}
      <rect x={x(limit) - 6} y={18} width={12} height={168} fill={TONE.sand} filter="url(#spray-s)" />
      <text x={x(limit) - 16} y={34} textAnchor="end" fontSize={29.9} fontWeight={850} fill={TONE.sand} fontFamily={STENCIL}>LIMIT {hbar(st.revenueLimit, 2)}</text>
      <text x={x(limit) - 16} y={64} textAnchor="end" className="mono" fontSize={16.9} fill={TONE.dust}>{Number(st.revenueMultipleBps) / 100}% of the revenue the chip has signed</text>
      {overs.length > 0 && <text x={x(limit) - 18} y={y + 48} textAnchor="end" fontSize={20.7} fontWeight={800} fill={TONE.vermilion} fontFamily={STENCIL}>{overs.length} REFUSED</text>}
    </svg></Chart>
  );
}

/** The clearing price at every checkpoint the auction recorded, the bids it took and the ones it refused, over time;
 *  underneath, how much of the bond's supply the auction's schedule had released. All read from the auction's own events. */
function PriceChart({ h, attempts, live }: { h: any; attempts: any[]; live: boolean }) {
  const W = 1000, H = 420, x0 = 96, x1 = 950, yTop = 34, yBot = 270, bandTop = 336, bandBot = 380;
  const cps: any[] = h.checkpoints;
  const bids: any[] = h.bids;
  const refused = attempts.filter((a) => !a.ok);
  // Events in the order they happened, evenly spaced: the auction moves in checkpoints and bids, not in wall-clock time.
  type Ev = { kind: "cp" | "bid" | "out"; atS: number; p: number; o: any };
  const evs: Ev[] = [
    ...cps.map((c) => ({ kind: "cp" as const, atS: c.atS, p: Number(c.perToken), o: c })),
    ...bids.map((b) => ({ kind: "bid" as const, atS: b.atS, p: Number(b.perToken), o: b })),
    ...refused.map((r) => ({ kind: "out" as const, atS: r.atS, p: Number(r.pricePerToken), o: r })),
  ].sort((p, q) => p.atS - q.atS || (p.kind === "cp" ? 1 : -1));
  if (!evs.length) return <p className="text-[13px] text-dust">no checkpoints recorded on this auction</p>;
  const pMax = Math.max(...evs.map((e) => e.p), 1) * 1.15;
  const n = evs.length + (live ? 1 : 0);
  const x = (i: number) => x0 + ((i + 0.5) / n) * (x1 - x0);
  const y = (p: number) => yBot - (p / pMax) * (yBot - yTop);
  const yb = (pct: number) => bandBot - (Math.min(100, pct) / 100) * (bandBot - bandTop);
  const cpIdx = evs.map((e, i) => (e.kind === "cp" ? i : -1)).filter((i) => i >= 0);
  const end = x(n - 1) + (x1 - x0) / n / 2;
  const step = cpIdx.length ? cpIdx.map((i, k) => (k ? `H ${x(i)} V ${y(evs[i].p)}` : `M ${x(i)} ${y(evs[i].p)}`)).join(" ") + ` H ${end}` : "";
  const band = cpIdx.length ? `M ${x(cpIdx[0])} ${bandBot} ` + cpIdx.map((i, k) => `${k ? `H ${x(i)} ` : ""}V ${yb(evs[i].o.releasedPct)}`).join(" ") + ` H ${end} V ${bandBot} Z` : "";
  const maxAmt = Math.max(...bids.map((b) => Number(b.amount)), 1);
  const ticks = [0.25, 0.5, 0.75, 1].map((f) => (pMax / 1.15) * f);
  const last = cpIdx.length ? evs[cpIdx[cpIdx.length - 1]].o : null;
  const every = Math.max(1, Math.ceil(evs.length / 12));
  return (
    <Chart>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`clearing price by event: ${cps.length} checkpoints, ${bids.length} bids taken, ${refused.length} refused`}>
        {ticks.map((p) => (
          <g key={p}>
            <line x1={x0} x2={x1} y1={y(p)} y2={y(p)} stroke="#202523" strokeWidth={1} />
            <text x={x0 - 10} y={y(p) + 4} textAnchor="end" className="mono" fontSize={16.2} fill={TONE.dust}>{hbar(BigInt(Math.round(p)), 2)}</text>
          </g>
        ))}
        <text x={4} y={yTop - 14} className="mono" fontSize={14.9} fill={TONE.dust}>HBAR/token</text>
        <path d={step} fill="none" stroke={TONE.amber} strokeWidth={4} />
        {last && <text x={end} y={y(Number(last.perToken)) - 12} textAnchor="end" fontSize={23.0} fontWeight={800} fill={TONE.amber} fontFamily={STENCIL}>{hbar(last.perToken, 3)}</text>}
        {evs.map((e, i) => {
          const cx = x(i), cy = y(e.p);
          if (e.kind === "cp") return <rect key={i} x={cx - 4} y={cy - 4} width={8} height={8} fill={TONE.amber}><title>{`checkpoint ${istTime(e.atS)}: clearing ${hbar(e.o.perToken, 3)} HBAR/token, ${e.o.releasedPct.toFixed(1)}% of supply released`}</title></rect>;
          if (e.kind === "out") return <g key={i}><path d={`M ${cx - 8} ${cy - 8} l 16 16 M ${cx + 8} ${cy - 8} l -16 16`} stroke={TONE.vermilion} strokeWidth={3.5} /><text x={cx} y={i % 2 ? cy + 30 : cy - 14} textAnchor="middle" className="mono" fontSize={14.9} fill={TONE.vermilion}>{shortRefusal(e.o.reason).toLowerCase()}</text><title>{`${e.o.name ?? "?"} ${hbar(e.o.pricePerToken, 3)} HBAR/token: ${reasonWords(e.o.reason)}`}</title></g>;
          const side = 9 + 15 * Math.sqrt(Number(e.o.amount) / maxAmt);
          return (
            <g key={i}>
              <rect x={cx - side / 2} y={cy - side / 2} width={side} height={side} fill={TONE.saffron}><title>{`${e.o.name ?? "?"} bid ${hbar(e.o.perToken, 3)} HBAR/token for ${hbar(e.o.amount, 3)} HBAR`}</title></rect>
              <text x={cx} y={cy - side / 2 - 6} textAnchor="middle" className="mono" fontSize={16.2} fill={TONE.sand}>{e.o.name ?? "?"}</text>
            </g>
          );
        })}
        <line x1={x0} x2={x1} y1={yBot} y2={yBot} stroke={TONE.rust} strokeWidth={1.5} />
        {evs.map((e, i) => (i % every === 0 ? <text key={`t${i}`} x={x(i)} y={yBot + 18} textAnchor="end" transform={`rotate(-35 ${x(i)} ${yBot + 18})`} className="mono" fontSize={14.9} fill={TONE.dust}>{istTime(e.atS).replace(" IST", "")}</text> : null))}
        {live && <text x={x(n - 1)} y={yBot + 18} textAnchor="middle" className="mono" fontSize={14.9} fill={TONE.sand}>now</text>}
        <path d={band} fill={TONE.saffron} fillOpacity={0.35} />
        <rect x={x0} y={bandTop} width={x1 - x0} height={bandBot - bandTop} fill="none" stroke="#2a302d" />
        <text x={x0 - 10} y={bandTop + 12} textAnchor="end" className="mono" fontSize={14.9} fill={TONE.dust}>supply</text>
        <text x={x0 - 10} y={bandTop + 31} textAnchor="end" className="mono" fontSize={14.9} fill={TONE.dust}>released</text>
        {last && <text x={x1 - 6} y={bandTop + 16} textAnchor="end" className="mono" fontSize={16.2} fill={TONE.sand}>{last.releasedPct.toFixed(1)}%</text>}
        <text x={x1} y={H - 8} textAnchor="end" className="mono" fontSize={14.9} fill={TONE.dust}>events in order, times IST; spacing is by event, not to time scale</text>
      </svg>
    </Chart>
  );
}

const RUNS: { label: string; address: string }[] = [...PAST_AUCTIONS.slice(0, -1).map((a: string, i: number) => ({ label: `run ${i + 1}`, address: a })), { label: "standing", address: AUCTION.auction }];

function PriceHistory({ live }: { live: boolean }) {
  const [run, setRun] = useState(RUNS.length - 1);
  const addr = RUNS[run].address;
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-[12px] uppercase tracking-[0.14em] text-dust">the clearing price, checkpoint by checkpoint</span>
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="which auction">
          {RUNS.map((r, i) => (
            <button key={r.address} type="button" role="tab" aria-selected={i === run} onClick={() => setRun(i)} className={`border px-2 py-[2px] text-[12px] font-bold uppercase ${i === run ? "border-amber bg-amber text-night" : "border-umber text-dust hover:text-sand"}`}>{r.label}</button>
          ))}
        </div>
      </div>
      <HistoryBody key={addr} addr={addr} live={live && addr === AUCTION.auction} />
      <p className="flex flex-wrap gap-x-6 gap-y-1 text-[12px] text-dust"><span><span className="text-amber">━</span> clearing price</span><span><span className="text-saffron">■</span> bid taken (size = amount)</span><span><span className="text-vermilion">✕</span> bid refused</span><span>runs 1 to 6 are earlier auctions of the same bond; run 6 stood open against the first bond</span></p>
    </section>
  );
}

function HistoryBody({ addr, live }: { addr: string; live: boolean }) {
  const cfg = { ...AUCTION, auction: addr };
  const hist = useLoad(() => Promise.all([readPriceHistory(fetch, cfg), readAttempts(fetch, cfg, 2)]), live ? 30000 : 0);
  if (!hist.data) return hist.error ? <Failed what="the auction's checkpoints" error={hist.error} /> : <Loading what="the auction's checkpoints" />;
  const [h, attempts] = hist.data as [any, any[]];
  return <PriceChart h={h} attempts={attempts} live={live} />;
}

function TryBid({ st }: { st: any }) {
  const [who, setWho] = useState(0);
  const [m, setM] = useState<any>(null);
  const [price, setPrice] = useState("");
  const [amt, setAmt] = useState("");
  const [ans, setAns] = useState<{ ok: boolean; why: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const b = AUCTION.bidders[who];
  useEffect(() => { setM(null); setAns(null); readMandate(fetch, b.evm).then(setM, () => setM(null)); }, [who, b.evm]);
  const tick = Number(st.tickPerToken) / TINY;
  const clearing = Number(st.clearingPerToken) / TINY;
  const room = Number(st.room) / TINY;
  const presets = m?.set
    ? [
        { label: "a bid that fits", p: clearing + Math.max(10 * tick, 0.01), a: Math.max(0.01, Math.min(room, (Number(m.maxExposure) - Number(m.spent)) / TINY) / 2) },
        { label: "over its price cap", p: Number(m.maxPricePerToken) / TINY + Math.max(10 * tick, 0.01), a: 0.01 },
        { label: "over the revenue limit", p: clearing + Math.max(10 * tick, 0.01), a: room + 0.5 },
      ]
    : [];
  const ask = async () => {
    setBusy(true);
    setAns(null);
    try {
      const perToken = BigInt(Math.round(Number(price) * TINY));
      const amount = BigInt(Math.round(Number(amt) * TINY));
      const r: any = await probeBid(fetch, AUCTION.mirror, { auction: AUCTION.auction, from: b.evm, priceQ96: priceToQ96(perToken, st.tickSpacing, AUCTION.tokenUnit), amountTinybar: amount });
      setAns(r.accepted ? { ok: true, why: "Uniswap's auction and the hook inside it would take this bid. Simulated: nothing was sent." } : { ok: false, why: `${r.reason.viaHook ? "refused by the hook" : "refused by the auction"}: ${reasonWords(r.reason)}` });
    } catch (e: any) {
      setAns({ ok: false, why: `could not ask: ${e.message}` });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="grid gap-6 border border-umber bg-soot p-4 sm:p-5 xl:grid-cols-[1fr_1fr]">
      <div className="flex flex-col gap-4">
        <Sign text="TRY A BID" tone="sand" className="h-[40px]" />
        <p className="text-[13px] text-dust">The mirror node simulates the call from the bidder's own address. No key, no money.</p>
        <div className="flex flex-wrap gap-2" role="tablist">
          {AUCTION.bidders.map((x: any, i: number) => (
            <button key={x.name} type="button" role="tab" aria-selected={i === who} onClick={() => setWho(i)} className={`border px-3 py-1 font-mono text-[13px] font-bold uppercase ${i === who ? "border-saffron bg-saffron text-night" : "border-rust text-dust hover:text-sand"}`}>{x.name}</button>
          ))}
        </div>
        <p className="font-mono text-[13px] text-sand">{m ? (m.set ? `caps from its human: ≤ ${hbar(m.maxPricePerToken, 2)} HBAR/token, ≤ ${hbar(m.maxExposure, 2)} HBAR in all (${hbar(m.spent, 3)} used)` : "no mandate: every bid is refused") : "reading its mandate…"}</p>
        <div className="flex flex-wrap gap-2">
          {presets.map((p) => (
            <button key={p.label} type="button" onClick={() => { setPrice(p.p.toFixed(3)); setAmt(p.a.toFixed(2)); setAns(null); }} className="border border-dashed border-dust px-3 py-1 text-[13px] text-sand hover:border-saffron hover:text-saffron">{p.label}</button>
          ))}
        </div>
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
          <label className="flex flex-col gap-1 text-[11px] uppercase tracking-[0.14em] text-dust">price, HBAR/token<input className="w-36 border border-rust bg-night px-2 py-2 font-mono text-[16px] text-sand" type="number" step="0.001" min="0" value={price} onChange={(e) => setPrice(e.target.value)} required /></label>
          <label className="flex flex-col gap-1 text-[11px] uppercase tracking-[0.14em] text-dust">amount, HBAR<input className="w-36 border border-rust bg-night px-2 py-2 font-mono text-[16px] text-sand" type="number" step="0.01" min="0" value={amt} onChange={(e) => setAmt(e.target.value)} required /></label>
          <button type="submit" disabled={busy} className="bg-saffron px-5 py-2 font-mono text-[14px] font-bold tracking-[0.1em] uppercase text-night hover:bg-sand disabled:opacity-50">{busy ? "asking…" : "ask the auction"}</button>
        </form>
      </div>
      <div className="flex min-h-[160px] flex-col justify-center gap-3">
        {ans ? (
          <>
            <Sign text={ans.ok ? "ACCEPTED" : "REFUSED"} tone={ans.ok ? "saffron" : "vermilion"} className="h-[11vh] min-h-[64px]" />
            <p className="text-[14px] leading-snug text-sand">{ans.why}</p>
          </>
        ) : (
          <Sign text="?" bare className="h-[11vh] min-h-[64px]" />
        )}
      </div>
    </section>
  );
}

export function AuctionPage() {
  const st = useLoad(() => readAuctionState(fetch), 20000);
  const at = useLoad(() => readAttempts(fetch), 30000);
  const s = st.data as any;
  const attempts = (at.data ?? []) as any[];
  if (!s) return st.error ? <Failed what="the auction" error={st.error} /> : <Loading what="the auction" />;
  const overs = attempts.filter((a) => !a.ok && a.reason?.name === "AboveRevenueLimit");
  const accepted = attempts.filter((a) => a.ok).length;
  const stage = (
    <>
      <section className="flex flex-col gap-3">
        <Ask>Who lends, and at what price?</Ask>
        <div className="flex flex-wrap items-end gap-4">
          <Sign text={hbar(s.clearingPerToken, 2)} tone="amber" className="h-[15vh] min-h-[70px]" />
          <span className="pb-2 text-[12px] uppercase leading-tight tracking-[0.14em] text-dust">HBAR per<br />bond token</span>
        </div>
      </section>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2" aria-label="how a bid is checked">
        {["BID", "UNISWAP CCA", "HOOK", "CHIP-SIGNED REVENUE"].map((w, i, all) => (
          <span key={w} className="flex items-center gap-3">
            <Sign text={w} tone={i === 2 ? "saffron" : "sand"} rows={7} className="h-[22px]" />
            {i < all.length - 1 && <span className="text-[18px] text-dust">→</span>}
          </span>
        ))}
      </div>
      <Say>The auction is Uniswap's code, unmodified. The hook inside it caps everything lent at what the box's chip has signed and the servicer has credited, read at every bid. Each paid call the box settles makes room for the next lender.</Say>
      <PriceHistory live={s.phase === "open"} />
      <section className="flex flex-col gap-2">
        <span className="text-[12px] uppercase tracking-[0.14em] text-dust">everything lent, by everyone, against the box's revenue</span>
        <Wall st={s} overs={overs} />
      </section>
      <TryBid st={s} />
      <Caveat>Uniswap is not deployed on Hedera, so I deployed the official auction code myself, with a zero-fee fee controller as a stand-in. The rival bidder is mine and authorised by the faster attestation path.</Caveat>
    </>
  );
  const paper = (
    <Paper slot={`auction ${s.phase} · block ${String(s.currentBlock)}`} led={s.phase === "open" ? "green" : "amber"} title="Auction receipt" sub={<>Uniswap CCA <PLink addr={AUCTION.auction}>{AUCTION.auction.slice(0, 10)}…</PLink> · {AUCTION.ensName}</>}>
      <PRule />
      <PH>Now</PH>
      <PLine k="clearing price" v={`${hbar(s.clearingPerToken, 3)} /token`} cls="text-[17px] font-extrabold" />
      <PLine k="floor" v={hbar(s.floorPerToken, 3)} />
      <PLine k="tick" v={hbar(s.tickPerToken, 3)} />
      <PLine k="raised (last checkpoint)" v={hbar(s.currencyRaised, 3)} />
      <PLine k="ends at block" v={`${String(s.endBlock)} (${Math.round(Number(s.endBlock > s.currentBlock ? s.endBlock - s.currentBlock : 0n) * 2 / 3600)} h)`} />
      <PRule />
      <PH>The revenue hook</PH>
      <PLine k="limit" v={`${Number(s.revenueMultipleBps) / 100}% of signed revenue`} />
      <PLine k="revenue limit" v={hbar(s.revenueLimit, 3)} />
      <PLine k="committed" v={hbar(s.totalCommitted, 3)} />
      <PLine k="room left" v={s.room > 0n ? hbar(s.room, 3) : <PStamp>FULL</PStamp>} />
      <PLine k="hook" v={<PLink addr={AUCTION.hook}>{AUCTION.hook.slice(0, 10)}…</PLink>} />
      <PRule />
      <PH>Every attempt · {accepted} in · {attempts.length - accepted} out</PH>
      {attempts.slice(0, 24).map((a) => (
        <PLine key={a.hash} k={<>{a.name ?? a.owner.slice(0, 8)} {hbar(a.pricePerToken, 3)}×{hbar(a.amount, 2)} <PLink tx={a.hash} /></>} v={a.ok ? "IN" : <PStamp>{shortRefusal(a.reason)}</PStamp>} />
      ))}
      <PFaint>Price per token × HBAR committed. A refused bid never becomes an event; it is a failed call the mirror node still lists with its reason.</PFaint>
    </Paper>
  );
  return <Page stage={stage} paper={paper} />;
}
