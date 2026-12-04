import { useState } from "react";
import front from "../../../dashboard/img/front.png";
import { Sign, TONE } from "../ui/led";
import { Ask, Say, Fold, Caveat, Num, Ext, Loading, Failed } from "../ui/bits";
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
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${revenue.length} paid calls from ${lanes.length} accounts`}>
      <text x={0} y={40} fontSize={18} fontWeight={800} fill={TONE.sand} fontFamily={STENCIL}>THE CHIP SIGNED</text>
      <rect x={x0 - 10} y={52} width={x1 - x0 + 20} height={8} fill={TONE.saffron} filter="url(#spray-s)" />
      {batches.map((bt) => (
        <g key={`b${bt.nonce}`}>
          <rect x={x(bt.at) - 2.5} y={30} width={5} height={36} fill={TONE.saffron} filter="url(#spray-s)" />
        </g>
      ))}
      {costs.map((c, i) => (
        <text key={`c${i}`} x={x(Math.min(b, Math.max(a, c.at)))} y={24} textAnchor="middle" fontSize={11} className="mono" fill={TONE.dust}>paid {c.counterparty.slice(0, 14)}</text>
      ))}
      {shown.map(([payer, xs], i) => {
        const y = top + i * laneH + laneH / 2;
        return (
          <g key={payer}>
            <text x={0} y={y + 4} className="mono" fontSize={12.5} fill={i === 0 ? TONE.sand : TONE.dust}>{payer}</text>
            <text x={x0 - 18} y={y + 4} textAnchor="end" className="mono" fontSize={12.5} fill={TONE.dust}>{xs.length}</text>
            <line x1={x0 - 10} x2={x1 + 10} y1={y} y2={y} stroke={TONE.rust} strokeWidth={1} strokeDasharray="2 5" />
            {xs.map((r: any, j: number) => (
              <rect key={j} x={x(r.at) - 2} y={y - 6} width={4} height={12} fill={TONE.saffron} fillOpacity={0.35 + 0.65 * Math.sqrt(Number(r.amountTinybar) / maxAmt)} />
            ))}
          </g>
        );
      })}
      <text x={x0} y={H - 8} className="mono" fontSize={12} fill={TONE.dust}>{istStamp(a)}</text>
      <text x={x1} y={H - 8} textAnchor="end" className="mono" fontSize={12} fill={TONE.dust}>{istStamp(b)}</text>
    </svg>
  );
}

function PayIt() {
  const cmd = `curl ${CONFIG.box}/info\n\n# pay with any x402 client for Hedera (@x402/fetch + @x402/hedera)\nPOST ${CONFIG.box}/v1/complete\n{"prompt": "hello", "max_tokens": 24}`;
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative border border-umber bg-soot p-4">
      <pre className="overflow-x-auto font-mono text-[13px] leading-relaxed text-sand">{cmd}</pre>
      <button type="button" className="absolute right-3 top-3 border border-saffron px-3 py-1 text-[12px] uppercase tracking-[0.14em] text-saffron hover:bg-saffron hover:text-night" onClick={() => { navigator.clipboard?.writeText(cmd); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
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
  return (
    <div className="flex flex-col gap-8">
      <section className="grid gap-6 lg:grid-cols-[1.3fr_1fr] lg:items-end">
        <div className="flex flex-col gap-3">
          <Ask>Is it earning right now?</Ask>
          <Sign text={online ? "ONLINE" : "OFFLINE"} tone={online ? "saffron" : "vermilion"} className="h-[17vh] min-h-[90px]" />
          <span className="font-mono text-[13px] text-dust">{online ? `last heartbeat on the ledger ${clock(now - v.presence.lastSeen)} ago` : v.presence.lastSeen ? `silent since ${istStamp(v.presence.lastSeen)}` : "never seen on the ledger"}</span>
        </div>
        <div className="flex flex-col gap-1 lg:items-end lg:text-right">
          <span className="text-[12px] uppercase tracking-[0.14em] text-dust">one call costs</span>
          <Num v={price ? hbar(BigInt(price), 4) : "····"} unit="HBAR" className="text-[48px] leading-none text-amber" />
          <span className="font-mono text-[13px] text-dust">{price ? `priced in US cents from Hedera's exchange-rate contract${disc > 0 ? `, ${disc}% rescue discount` : ""}` : "the box did not answer"}</span>
        </div>
      </section>
      <Say>A Dell OptiPlex sells small model completions over x402 on Hedera. Each paid call is a receipt; its TPM chip signs them in batches, and only a signed batch moves money into the bond's reserve.</Say>
      <figure className="flex flex-col gap-2">
        <img src={front} alt="The front of the OptiPlex, rendered as LED dots" className="w-full max-w-[1100px]" />
        <figcaption className="text-[12px] text-dust">The box pays from its reserve. It does not have to be on for a coupon to be paid.</figcaption>
      </figure>
      <Crowd revenue={v.revenue} batches={v.batches} costs={v.costs} />
      <Caveat>Most of these accounts are mine, including a wash-payment test that the chip signed like any other; the chip proves which machine signed, not that a buyer is independent. The lender agents trace the funding on the mirror node and say so.</Caveat>
      <section className="grid gap-6 lg:grid-cols-[1fr_1fr]">
        <div className="flex flex-col gap-3">
          <span className="text-[12px] uppercase tracking-[0.14em] text-dust">pay it yourself</span>
          <PayIt />
        </div>
        <div className="flex flex-col gap-1 font-mono text-[14px]">
          <span className="text-[12px] uppercase tracking-[0.14em] text-dust">in the latest ledger messages</span>
          <span><b className="text-saffron">{v.revenue.length}</b> paid calls from <b className="text-saffron">{v.distinctPayers}</b> accounts</span>
          <span><b className="text-saffron">{v.batches.length}</b> batches signed by the chip</span>
          {v.settlement && <span><b className="text-saffron">{v.settlement.pendingReceipts}</b> calls waiting for the next batch{v.settlement.submitterBalanceTinybar !== null ? ` · submitter holds ${hbar(BigInt(v.settlement.submitterBalanceTinybar), 2)} HBAR` : ""}</span>}
          {v.costs.length > 0 && <span>the box bought <b className="text-saffron">{v.costs.length}</b> inputs over x402 itself</span>}
          <span className="mt-2"><Ext href={`https://hashscan.io/testnet/topic/${CONFIG.topic}`}>ledger topic {CONFIG.topic} ↗</Ext></span>
        </div>
      </section>
      <Fold title="Batches and calls">
        <ul className="grid gap-1 md:grid-cols-2">
          {v.batches.slice(0, 10).map((b: any) => <li key={`b${b.nonce}`}>batch #{b.nonce} · {b.receipts} calls · {hbar(b.totalTinybar)} HBAR · {istTime(b.at)}</li>)}
          {v.revenue.slice(0, 16).map((r: any, i: number) => <li key={`r${i}`}>{r.payer} · {hbar(r.amountTinybar)} HBAR · {istTime(r.at)}</li>)}
          {v.costs.slice(0, 4).map((c: any, i: number) => <li key={`c${i}`}>paid {c.counterparty} · {c.amount} units of {c.asset} · {istTime(c.at)}</li>)}
        </ul>
      </Fold>
    </div>
  );
}
