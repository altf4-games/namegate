import { useEffect, useState } from "react";
import { Sign, TONE } from "../ui/led";
import { Ask, Say, Fold, Caveat, Tx, Addr, Loading, Failed } from "../ui/bits";
import { shortRefusal } from "../ui/refusal";
import { useLoad } from "../lib/useLoad";
import { AUCTION, readAuctionState, readAttempts, readMandate, reasonWords, probeBid, priceToQ96, hbar, istStamp } from "../lib/data";

const STENCIL = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const TINY = 100_000_000;

/** Everything lent, by everyone, against a wall set by what the chip has signed. */
function Wall({ st, overs }: { st: any; overs: any[] }) {
  const W = 1000, H = 190, y = 110, x0 = 20, x1 = 980;
  const limit = Number(st.revenueLimit), committed = Number(st.totalCommitted);
  const maxV = Math.max(limit, committed, ...overs.map((o) => Number(o.reason?.args?.[0] ?? 0))) * 1.12 || 1;
  const x = (v: number) => x0 + (v / maxV) * (x1 - x0);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`committed ${hbar(st.totalCommitted)} HBAR against a limit of ${hbar(st.revenueLimit)} HBAR`}>
      <line x1={x0} x2={x1} y1={y} y2={y} stroke={TONE.rust} strokeWidth={2} strokeDasharray="6 5" />
      <rect x={x0} y={y - 16} width={Math.max(0, x(committed) - x0)} height={32} fill={TONE.saffron} filter="url(#spray-s)" />
      <text x={x0} y={y + 46} className="mono" fontSize={13} fill={TONE.sand}>lent so far {hbar(st.totalCommitted, 3)} HBAR</text>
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
      <rect x={x(limit) - 6} y={18} width={12} height={150} fill={TONE.sand} filter="url(#spray-s)" />
      <text x={x(limit) - 16} y={34} textAnchor="end" fontSize={26} fontWeight={850} fill={TONE.sand} fontFamily={STENCIL}>LIMIT {hbar(st.revenueLimit, 2)}</text>
      <text x={x(limit) - 16} y={54} textAnchor="end" className="mono" fontSize={12.5} fill={TONE.dust}>{Number(st.revenueMultipleBps) / 100}% of the revenue the chip has signed</text>
      {overs.length > 0 && <text x={Math.min(x1, x(limit) + 18)} y={y - 40} fontSize={18} fontWeight={800} fill={TONE.vermilion} fontFamily={STENCIL}>{overs.length} REFUSED</text>}
    </svg>
  );
}

/** Each attempt at its price, one lane per bidder: lit if the auction took it, a red cross if it bounced and why. */
function Ladder({ st, attempts }: { st: any; attempts: any[] }) {
  const names = AUCTION.bidders.map((b: any) => b.name);
  const W = 1000, laneH = 64, top = 40, H = top + names.length * laneH + 40, x0 = 110, x1 = 980;
  const prices = attempts.map((a) => Number(a.pricePerToken));
  const lo = Number(st.floorPerToken) * 0.9, hi = Math.max(...prices, Number(st.clearingPerToken)) * 1.08;
  const x = (p: number) => x0 + ((p - lo) / Math.max(1, hi - lo)) * (x1 - x0);
  const maxAmt = Math.max(...attempts.map((a) => Number(a.amount)), 1);
  const clear = x(Number(st.clearingPerToken));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="every bid attempt by price">
      <line x1={clear} x2={clear} y1={top - 18} y2={H - 30} stroke={TONE.sand} strokeWidth={3} />
      <text x={clear + 8} y={top - 6} fontSize={20} fontWeight={850} fill={TONE.sand} fontFamily={STENCIL}>CLEARING {hbar(st.clearingPerToken, 3)}</text>
      {names.map((n: string, i: number) => {
        const y = top + i * laneH + laneH / 2 + 8;
        return (
          <g key={n}>
            <text x={0} y={y + 6} fontSize={22} fontWeight={800} fill={TONE.sand} fontFamily={STENCIL}>{n.toUpperCase()}</text>
            <line x1={x0} x2={x1} y1={y} y2={y} stroke={TONE.rust} strokeWidth={1} strokeDasharray="2 5" />
            {attempts.filter((a) => a.name === n).map((a) => {
              const cx = x(Number(a.pricePerToken));
              const r = 6 + 14 * Math.sqrt(Number(a.amount) / maxAmt);
              return a.ok ? (
                <circle key={a.hash} cx={cx} cy={y} r={r} fill={TONE.saffron} fillOpacity={0.8} filter="url(#spray-s)"><title>{`${hbar(a.pricePerToken, 3)} HBAR/token, ${hbar(a.amount, 3)} HBAR, accepted`}</title></circle>
              ) : (
                <g key={a.hash}>
                  <path d={`M ${cx - 8} ${y - 8} L ${cx + 8} ${y + 8} M ${cx + 8} ${y - 8} L ${cx - 8} ${y + 8}`} stroke={TONE.vermilion} strokeWidth={3.5} filter="url(#spray-s)" />
                  <title>{`${hbar(a.pricePerToken, 3)} HBAR/token, ${hbar(a.amount, 3)} HBAR: ${reasonWords(a.reason)}`}</title>
                </g>
              );
            })}
          </g>
        );
      })}
      <text x={x0} y={H - 8} className="mono" fontSize={12} fill={TONE.dust}>{hbar(BigInt(Math.round(lo)), 2)} HBAR per token</text>
      <text x={x1} y={H - 8} textAnchor="end" className="mono" fontSize={12} fill={TONE.dust}>{hbar(BigInt(Math.round(hi)), 2)}</text>
    </svg>
  );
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
    <section className="grid gap-6 border border-umber bg-soot p-5 lg:grid-cols-[1fr_1fr]">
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
  return (
    <div className="flex flex-col gap-9">
      <section className="grid gap-6 lg:grid-cols-[1.3fr_1fr] lg:items-end">
        <div className="flex flex-col gap-3">
          <Ask>Who lends, and at what price?</Ask>
          <div className="flex items-end gap-4">
            <Sign text={hbar(s.clearingPerToken, 2)} tone="amber" className="h-[17vh] min-h-[90px]" />
            <span className="pb-3 text-[13px] uppercase leading-tight tracking-[0.14em] text-dust">HBAR per<br />bond token</span>
          </div>
        </div>
        <div className="flex flex-col gap-1 font-mono text-[14px] lg:items-end lg:text-right">
          <span className="text-[12px] uppercase tracking-[0.14em] text-dust">Uniswap continuous clearing auction · {s.phase}</span>
          <span><b className="text-saffron">{accepted}</b> bids in · <b className="text-vermilion">{attempts.length - accepted}</b> bounced</span>
          <span>floor {hbar(s.floorPerToken, 2)} · raised {hbar(s.currencyRaised, 3)} HBAR</span>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" aria-label="how a bid is checked">
        {["BID", "UNISWAP CCA", "HOOK", "CHIP-SIGNED REVENUE"].map((w, i, all) => (
          <span key={w} className="flex items-center gap-4">
            <Sign text={w} tone={i === 2 ? "saffron" : "sand"} className="h-[34px]" />
            {i < all.length - 1 && <span className="font-mono text-[22px] text-dust">→</span>}
          </span>
        ))}
      </div>
      <Say>The auction is Uniswap's code, unmodified. The hook inside it caps everything lent at what the box's chip has signed and the servicer has credited, read at every bid. Each paid call the box settles makes room for the next lender.</Say>

      <Wall st={s} overs={overs} />
      {at.data ? <Ladder st={s} attempts={attempts} /> : at.error ? <Failed what="bid attempts" error={at.error} /> : <Loading what="bid attempts" />}

      <TryBid st={s} />

      <Caveat>Uniswap is not deployed on Hedera, so I deployed the official auction code myself, with a zero-fee fee controller as a stand-in. The rival bidder is mine and authorised by the faster attestation path.</Caveat>

      <Fold title="Every attempt, with its reason">
        <ul className="grid gap-1">
          {attempts.slice(0, 40).map((a) => (
            <li key={a.hash}><span className={a.ok ? "text-saffron" : "text-vermilion"}>{a.ok ? "IN " : `${shortRefusal(a.reason)} `}</span>· {a.name ?? a.owner.slice(0, 10)} · {hbar(a.pricePerToken, 3)} HBAR/token · {hbar(a.amount, 3)} HBAR · {istStamp(a.atS)} · <Tx hash={a.hash} /></li>
          ))}
        </ul>
        <p className="mt-2">auction <Addr id={AUCTION.auction} /> · revenue hook <Addr id={AUCTION.hook} /> · ENS name {AUCTION.ensName}</p>
      </Fold>
    </div>
  );
}
