import { useEffect, useState } from "react";
import { Sign, TONE } from "../ui/led";
import { Ask, Say, Caveat, Tx, Ext, Loading } from "../ui/bits";
import { Page, Paper, PLine, PRule, PH, PFaint, PStamp, Chart } from "../ui/paper";
import { CONFIG, LENDERS, replayTopic, preload, decodeFacts, hbar, istStamp } from "../lib/data";

const STENCIL = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const tsS = (t: string) => Number(String(t).split(".")[0]);
const perToken = (q96: string | bigint, unit = 1_000_000n) => (BigInt(q96) * unit + (1n << 95n)) >> 96n;
const factsOf = (rec: any) => { try { return JSON.parse(decodeFacts(rec.body)); } catch { return null; } };

type Result = { cycles: any[]; problems?: string[] };
const kindOf = (c: any) => {
  const d = c.decision.body.decision;
  if (!d) return "error";
  if (d.action !== "bid") return "abstain";
  return c.outcome.body.result === "accepted" || c.bidTx ? "bid" : "noBid";
};

/** Each decision cycle as a mark on the agent's own time line. */
function Track({ name, r, pick, onPick }: { name: string; r: Result; pick: number | null; onPick: (i: number) => void }) {
  const W = 1000, H = 92, y = 48, x0 = 140, x1 = 980;
  const ts = r.cycles.map((c) => tsS(c.decision.consensusTimestamp));
  const a = Math.min(...ts), b = Math.max(...ts);
  const x = (t: number) => (r.cycles.length === 1 ? (x0 + x1) / 2 : x0 + ((t - a) / Math.max(1, b - a)) * (x1 - x0));
  return (
    <Chart min={560}><svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="group" aria-label={`${name}: ${r.cycles.length} decision cycles`}>
      <text x={0} y={y + 8} fontSize={29.9} fontWeight={850} fill={TONE.sand} fontFamily={STENCIL}>{name.toUpperCase()}</text>
      <rect x={x0 - 10} y={y - 3} width={x1 - x0 + 20} height={6} fill={TONE.saffron} filter="url(#spray-s)" />
      {r.cycles.map((c, i) => {
        const k = kindOf(c);
        const cx = x(ts[i]);
        const sel = pick === i;
        const fail = c.checks.some((q: any) => !q.ok);
        return (
          <g key={i} role="button" tabIndex={0} aria-label={`${k} at ${istStamp(ts[i])}`} onClick={() => onPick(i)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") onPick(i); }} style={{ cursor: "pointer" }}>
            <circle cx={cx} cy={y} r={20} fill="transparent" />
            {sel && <circle cx={cx} cy={y} r={19} fill="none" stroke={TONE.sand} strokeWidth={2} />}
            {k === "bid" && <circle cx={cx} cy={y} r={12} fill={TONE.saffron} filter="url(#spray-s)" />}
            {k === "abstain" && <circle cx={cx} cy={y} r={11} fill="#0f1211" stroke={TONE.dust} strokeWidth={2.5} strokeDasharray="3 3" />}
            {(k === "noBid" || k === "error") && <path d={`M ${cx - 8} ${y - 8} l 16 16 M ${cx + 8} ${y - 8} l -16 16`} stroke={fail ? TONE.vermilion : TONE.dust} strokeWidth={3.5} />}
            {fail && <circle cx={cx} cy={y - 22} r={4} fill={TONE.vermilion} />}
          </g>
        );
      })}
      <text x={x0} y={H - 4} className="mono" fontSize={16.2} fill={TONE.dust}>{istStamp(a)}</text>
      <text x={x1} y={H - 4} textAnchor="end" className="mono" fontSize={16.2} fill={TONE.dust}>{istStamp(b)}</text>
    </svg></Chart>
  );
}

function Cycle({ c, agent }: { c: any; agent: (typeof LENDERS)[number] }) {
  const d = c.decision.body.decision;
  const o = c.outcome.body;
  const f = factsOf(c.facts);
  const [more, setMore] = useState(false);
  const pa: any[] = d?.payerAssessments ?? [];
  const indep = pa.filter((x) => x.independent).length;
  const clearing = f?.auction?.pricesPerTokenTinybar?.clearing ?? (f?.auction?.clearingPriceQ96 ? String(perToken(f.auction.clearingPriceQ96)) : null);
  const unaware = String(c.decision.body.promptVersion ?? "").endsWith("-unaware");
  return (
    <section className="grid gap-6 border border-umber bg-soot p-4 sm:p-5 xl:grid-cols-[1fr_1.2fr]">
      <div className="flex flex-col gap-4">
        <span className="font-mono text-[13px] text-dust">{istStamp(tsS(c.decision.consensusTimestamp))} · prompt {c.decision.body.promptVersion}{unaware ? " (mandate hidden from the model)" : ""}</span>
        <Sign text={d ? (d.action === "bid" ? "BID" : "ABSTAINED") : "NO ANSWER"} tone={d ? (d.action === "bid" ? "saffron" : "sand") : "vermilion"} className="h-[64px]" />
        {d?.action === "bid" && <p className="font-mono text-[15px]">asked ≤ <b className="text-saffron">{hbar(BigInt(d.maxPricePerToken), 3)}</b> HBAR/token for <b className="text-saffron">{hbar(BigInt(d.amountTinybar), 3)}</b> HBAR{clearing ? ` · clearing was ${hbar(BigInt(clearing), 3)}` : ""}</p>}
        <p className="font-mono text-[14px]">outcome: <b className={o.result === "accepted" ? "text-saffron" : "text-sand"}>{o.result}</b>{o.why ? ` · ${o.why}` : ""}{o.bid?.revert ? ` · ${o.bid.revert}` : ""} {c.bidTx && <Tx hash={c.bidTx} />}</p>
        <div className="flex flex-col gap-2">
          <span className="text-[12px] uppercase tracking-[0.14em] text-dust">who paid the box, as the model judged them</span>
          <div className="flex flex-wrap gap-[6px]" aria-label={`${indep} of ${pa.length} payers called independent`}>
            {pa.map((x, i) => (
              <span key={i} title={`${x.account ?? x.payer ?? ""}: ${x.independent ? "independent" : "not independent"}${x.why ? ` · ${x.why}` : ""}`} className={`inline-block h-[18px] w-[18px] rounded-full ${x.independent ? "bg-saffron" : "border-2 border-dashed border-dust"}`} />
            ))}
          </div>
          <span className="font-mono text-[13px]"><b className="text-saffron">{indep}</b> of {pa.length} called independent</span>
        </div>
      </div>
      <div className="flex flex-col gap-4">
        {d && (
          <blockquote className="border-l-2 border-saffron pl-4 text-[14px] leading-snug text-sand">
            “{more || d.reasoning.length < 320 ? d.reasoning : `${d.reasoning.slice(0, 300)}…`}”
            {d.reasoning.length >= 320 && <button type="button" onClick={() => setMore(!more)} className="ml-2 font-mono text-[12px] text-saffron underline">{more ? "less" : "all of it"}</button>}
          </blockquote>
        )}
        <div className="flex flex-col gap-1">
          <span className="text-[12px] uppercase tracking-[0.14em] text-dust">checks your browser just re-ran from the ledger</span>
          <ul className="grid gap-[3px] font-mono text-[12.5px]">
            {c.checks.map((q: any) => <li key={q.name} className="flex gap-2"><span className={q.ok ? "text-saffron" : "text-vermilion"}>{q.ok ? "■" : "✕"}</span><span className={q.ok ? "text-sand/90" : "text-vermilion"}>{q.name}</span></li>)}
          </ul>
        </div>
        <Ext href={`https://hashscan.io/testnet/topic/${agent.topic}`}>topic {agent.topic} · messages #{c.facts.firstSequence}, #{c.decision.firstSequence}, #{c.outcome.firstSequence} ↗</Ext>
      </div>
    </section>
  );
}

export function AgentsPage() {
  const [results, setResults] = useState<Record<string, Result>>({});
  const [pick, setPick] = useState<{ name: string; i: number } | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      for (const a of LENDERS) {
        let r: Result;
        try { r = (await replayTopic(fetch, CONFIG.mirror, a.topic, { preload })) as Result; } catch (e: any) { r = { cycles: [], problems: [e.message] }; }
        if (!live) return;
        setResults((p) => ({ ...p, [a.name]: r }));
        if (r.cycles.length) setPick((p) => p ?? { name: a.name, i: r.cycles.length - 1 });
      }
    })();
    return () => { live = false; };
  }, []);
  const all = Object.values(results).flatMap((r) => r.cycles.flatMap((c) => c.checks));
  const ok = all.filter((x: any) => x.ok).length;
  const done = Object.keys(results).length === LENDERS.length;
  const agent = LENDERS.find((a) => a.name === pick?.name);
  const cyc = pick ? results[pick.name]?.cycles[pick.i] : null;
  const stage = (
    <>
      <section className="flex flex-col gap-3">
        <Ask>Why did the agent bid that?</Ask>
        {all.length ? <Sign text={`${ok}/${all.length}`} tone={ok === all.length ? "saffron" : "vermilion"} className="h-[15vh] min-h-[70px]" /> : <Sign text="..." bare className="h-[15vh] min-h-[70px]" />}
        <p className="text-[13px] text-dust">checks passed, re-run in this browser from the agents' own Hedera topics{done ? "" : " (still replaying)"}</p>
      </section>
      <Say>Code gathers the facts, a model decides, and both are published to the agent's Hedera topic and reach consensus before the bid. Anyone can replay a decision; your browser just did.</Say>
      <div className="flex flex-col gap-2">
        {LENDERS.map((a) => (results[a.name] ? (results[a.name].cycles.length ? <Track key={a.name} name={a.name} r={results[a.name]} pick={pick?.name === a.name ? pick.i : null} onPick={(i) => setPick({ name: a.name, i })} /> : <p key={a.name} className="text-[13px] text-vermilion">{a.name}: {results[a.name].problems?.join("; ") || "no cycles"}</p>) : <Loading key={a.name} what={`${a.name}'s topic`} />))}
        <p className="flex flex-wrap gap-x-6 gap-y-1 text-[12px] text-dust"><span><span className="text-saffron">●</span> bid placed</span><span>◌ abstained</span><span>✕ no bid sent</span><span>click a mark, or a line on the receipt</span></p>
      </div>
      {cyc && agent && <Cycle c={cyc} agent={agent} />}
      <Caveat>Both lenders run on a timer on the borrower's own machine, every 30 minutes, each paying for its model call from its own account. An independent lender would run elsewhere. The ledger shows that a model call was paid for, not which model answered, and the model often judged badly.</Caveat>
    </>
  );
  const paper = (
    <Paper slot={done ? `${Object.values(results).reduce((n, r) => n + r.cycles.length, 0)} decision cycles replayed` : "replaying the agents' topics"} led={!done ? "amber" : ok === all.length ? "green" : "red"} title="Decision log" sub="every cycle each lender published, newest first">
      {LENDERS.map((a) => (
        <div key={a.name}>
          <PRule />
          <PH>{a.name} · ERC-8004 #{a.id}</PH>
          {(results[a.name]?.cycles ?? []).map((c, i) => ({ c, i })).reverse().map(({ c, i }) => {
            const d = c.decision.body.decision;
            const sel = pick?.name === a.name && pick.i === i;
            const fail = c.checks.some((q: any) => !q.ok);
            return (
              <button key={i} type="button" onClick={() => setPick({ name: a.name, i })} className={`block w-full text-left hover:bg-[#d6d9d0] ${sel ? "bg-[#d6d9d0] font-bold" : ""}`}>
                <PLine k={`${istStamp(tsS(c.decision.consensusTimestamp)).replace(" IST", "")} ${d ? d.action : "no answer"}`} v={fail ? <PStamp>CHECK FAILED</PStamp> : c.outcome.body.result} />
              </button>
            );
          })}
        </div>
      ))}
      <PRule />
      <PFaint>From a terminal: npm run box:verify -- a (or b). Topics {LENDERS.map((a) => a.topic).join(", ")}.</PFaint>
    </Paper>
  );
  return <Page stage={stage} paper={paper} />;
}
