import { useState } from "react";
import front from "../../../dashboard/img/front.png";
import back from "../../../dashboard/img/back.png";
import fan from "../../../dashboard/img/fan.png";
import { Sign, TONE } from "../ui/led";
import { Ask, Say, Caveat, Num, Loading, Failed } from "../ui/bits";
import { Page, Paper, PLine, PRule, PH, PFaint, PLink, Chart } from "../ui/paper";
import { useLoad, useNow } from "../lib/useLoad";
import { CONFIG, readChain, readTopic, deriveView, readQuote, hbar, istTime, istStamp, clock } from "../lib/data";

const STENCIL = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

/** Every paid call as a dot on a time line, one lane per paying account: the crowd, and how much of it is one wallet. */
function Crowd({ revenue, batches, costs }: { revenue: any[]; batches: any[]; costs: any[] }) {
  const byPayer = new Map<string, any[]>();
  for (const r of revenue) byPayer.set(r.payer, [...(byPayer.get(r.payer) ?? []), r]);
  const lanes = [...byPayer.entries()].sort((p, q) => q[1].length - p[1].length);
  const shown = lanes.slice(0, 7);
  const rest = lanes.slice(7).flatMap(([, xs]) => xs);
  if (rest.length) shown.push([`${lanes.length - 7} more accounts`, rest]);
  const times = [...revenue.map((r) => r.at), ...batches.map((b) => b.at)];
  const a = Math.min(...times), b = Math.max(...times);
  const W = 1000, laneH = 30, top = 92, H = top + shown.length * laneH + 40, x0 = 190, x1 = 980;
  const x = (t: number) => x0 + ((t - a) / Math.max(1, b - a)) * (x1 - x0);
  const maxAmt = Math.max(...revenue.map((r) => Number(r.amountTinybar)), 1);
  return (
    <Chart><svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${revenue.length} paid calls from ${lanes.length} accounts`}>
      <text x={0} y={40} fontSize={20.7} fontWeight={800} fill={TONE.sand} fontFamily={STENCIL}>THE CHIP SIGNED</text>
      <rect x={x0 - 10} y={52} width={x1 - x0 + 20} height={8} fill={TONE.saffron} filter="url(#spray-s)" />
      {batches.map((bt) => (
        <g key={`b${bt.nonce}`}>
          <rect x={x(bt.at) - 2.5} y={30} width={5} height={36} fill={TONE.saffron} filter="url(#spray-s)" />
        </g>
      ))}
      {costs.map((c, i) => (
        <text key={`c${i}`} x={x(Math.min(b, Math.max(a, c.at)))} y={24} textAnchor="middle" fontSize={14.9} className="mono" fill={TONE.dust}>paid {c.counterparty.slice(0, 14)}</text>
      ))}
      {shown.map(([payer, xs], i) => {
        const y = top + i * laneH + laneH / 2;
        return (
          <g key={payer}>
            <text x={0} y={y + 4} className="mono" fontSize={16.9} fill={i === 0 ? TONE.sand : TONE.dust}>{payer}</text>
            <text x={x0 - 18} y={y + 4} textAnchor="end" className="mono" fontSize={16.9} fill={TONE.dust}>{xs.length}</text>
            <line x1={x0 - 10} x2={x1 + 10} y1={y} y2={y} stroke={TONE.rust} strokeWidth={1} strokeDasharray="2 5" />
            {xs.map((r: any, j: number) => (
              <rect key={j} x={x(r.at) - 2} y={y - 6} width={4} height={12} fill={TONE.saffron} fillOpacity={0.35 + 0.65 * Math.sqrt(Number(r.amountTinybar) / maxAmt)} />
            ))}
          </g>
        );
      })}
      <text x={x0} y={H - 8} className="mono" fontSize={16.2} fill={TONE.dust}>{istStamp(a)}</text>
      <text x={x1} y={H - 8} textAnchor="end" className="mono" fontSize={16.2} fill={TONE.dust}>{istStamp(b)}</text>
    </svg></Chart>
  );
}

function PayIt() {
  const cmd = `curl ${CONFIG.box}/info\n\n# pay with any x402 client for Hedera\n# (@x402/fetch + @x402/hedera)\nPOST ${CONFIG.box}/v1/complete\n{"prompt": "hello", "max_tokens": 24}`;
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2">
      <pre className="overflow-x-auto whitespace-pre-wrap break-all border-2 border-dashed border-[#80847a] p-3 text-[12px] leading-relaxed">{cmd}</pre>
      <button type="button" className="mt-2 border-2 border-ink px-3 py-1 text-[12px] font-extrabold uppercase tracking-[0.1em] hover:bg-ink hover:text-paper" onClick={() => { navigator.clipboard?.writeText(cmd); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
        {copied ? "copied" : "copy"}
      </button>
    </div>
  );
}

export function BoxPage() {
  const now = useNow();
  const load = useLoad(async () => {
    const [chain, events] = await Promise.all([readChain(fetch), readTopic(fetch)]);
    return deriveView(chain, events, null, Math.floor(Date.now() / 1000));
  }, 20000);
  const quote = useLoad(readQuote, 30000);
  const v = load.data as any;
  if (!v) return load.error ? <Failed what="the box's ledger" error={load.error} /> : <Loading what="the box's ledger" />;
  const online = v.presence.status === "online";
  const price = quote.data?.payment?.amountTinybar;
  const disc = quote.data?.rescue ? Number(quote.data.rescue.discountBps) / 100 : 0;
  const stage = (
    <>
      <section className="flex flex-col gap-3">
        <Ask>Is it earning right now?</Ask>
        <Sign text={online ? "ONLINE" : "OFFLINE"} tone={online ? "saffron" : "vermilion"} className="h-[15vh] min-h-[70px]" />
        <div className="flex flex-wrap items-end gap-x-10 gap-y-2">
          <span className="flex flex-col"><span className="text-[12px] uppercase tracking-[0.14em] text-dust">one call costs</span><Num v={price ? hbar(BigInt(price), 4) : "····"} unit="HBAR" className="text-[40px] leading-none text-amber" /></span>
          <span className="text-[13px] text-dust">{price ? `priced in US cents from Hedera's exchange-rate contract${disc > 0 ? `, ${disc}% rescue discount` : ""}` : "the box did not answer"}</span>
        </div>
      </section>
      <div className="grid items-start gap-6 sm:grid-cols-[minmax(0,1fr)_200px]">
        <Say>A Dell OptiPlex sells small model completions over x402 on Hedera. Each paid call is a receipt; its TPM chip signs them in batches, and only a signed batch moves money into the bond's reserve.</Say>
        <figure className="flex max-w-[240px] flex-col gap-2 sm:max-w-none">
          <img src={fan} alt="The box's blower fan, rendered as LED dots" className="w-full" />
          <figcaption className="text-[12px] text-dust">Its blower. A local model (Qwen2.5 1.5B on llama.cpp) answers each paid call.</figcaption>
        </figure>
      </div>
      <figure className="flex flex-col gap-2">
        <img src={front} alt="The front of the OptiPlex, rendered as LED dots" className="w-full" />
        <img src={back} alt="The back of the OptiPlex, rendered as LED dots" className="w-full" />
        <figcaption className="text-[12px] text-dust">Front and back of the box. The bond pays from its reserve: the box does not have to be on for a coupon to be paid.</figcaption>
      </figure>
      <Crowd revenue={v.revenue} batches={v.batches} costs={v.costs} />
      <Caveat>Most of these accounts are mine, including a wash-payment test that the chip signed like any other; the chip proves which machine signed, not that a buyer is independent. The lender agents trace the funding on the mirror node and say so.</Caveat>
    </>
  );
  const st = v.settlement;
  const paper = (
    <Paper slot={online ? `box online, heard ${clock(now - v.presence.lastSeen)} ago` : v.presence.lastSeen ? `box silent since ${istStamp(v.presence.lastSeen)}` : "box never seen"} led={online ? "green" : "red"} title="Box Bond" sub="Dell OptiPlex 7040 with a Nuvoton TPM 2.0">
      <PRule />
      <PH>Batches the chip signed</PH>
      {v.batches.slice(0, 8).map((b: any) => <PLine key={b.nonce} k={`#${b.nonce}  ${b.receipts} call${b.receipts === 1 ? "" : "s"}  ${istTime(b.at).replace(" IST", "")}`} v={hbar(b.totalTinybar)} />)}
      {st && <PLine k="waiting for the next batch" v={String(st.pendingReceipts)} />}
      {st?.submitterBalanceTinybar != null && <PLine k="batch submitter holds" v={`${hbar(BigInt(st.submitterBalanceTinybar), 2)} HBAR`} />}
      {st?.failedAttempts ? <PLine k="settling is failing" v={`${st.failedAttempts} tries`} /> : null}
      <PRule />
      <PH>Paid calls</PH>
      {v.revenue.slice(0, 12).map((r: any, i: number) => <PLine key={i} k={`${r.payer}  ${istTime(r.at).replace(" IST", "")}`} v={hbar(r.amountTinybar)} cls={i > 7 ? "text-[#5d6158]" : ""} />)}
      <PFaint>{v.distinctPayers} distinct payers among the latest {v.revenue.length} calls; most are mine.</PFaint>
      {v.costs.length > 0 && <><PRule /><PH>What the box paid for</PH>{v.costs.slice(0, 3).map((c: any, i: number) => <PLine key={i} k={`${c.counterparty} ${istTime(c.at).replace(" IST", "")}`} v={`${c.amount} ${c.asset}`} />)}</>}
      <PRule />
      <PH>Pay it yourself</PH>
      <PayIt />
      <p className="mt-3"><PLink href={`https://hashscan.io/testnet/topic/${CONFIG.topic}`}>ledger topic {CONFIG.topic}</PLink></p>
    </Paper>
  );
  return <Page stage={stage} paper={paper} />;
}
