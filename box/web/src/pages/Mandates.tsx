import { Sign, TONE } from "../ui/led";
import { Ask, Say, Caveat, Loading, Failed } from "../ui/bits";
import { Page, Paper, PLine, PRule, PH, PFaint, PLink, Chart } from "../ui/paper";
import { useLoad } from "../lib/useLoad";
import { readMandates, readMandateRefusals, ENS, hbar, istStamp } from "../lib/data";

const STENCIL = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

/** One agent's two caps as walls; bids its hook refused are drawn where they hit. */
function Caps({ m, refused }: { m: any; refused: any[] }) {
  const W = 1000, H = 210, x0 = 10, x1 = 990;
  const cap = Number(m.mirror.maxPricePerToken), expo = Number(m.mirror.maxExposure), spent = Number(m.mirror.spent);
  const priceRef = refused.filter((r) => r.reason.name === "PriceAboveMandate");
  const expoRef = refused.filter((r) => r.reason.name === "ExposureAboveMandate");
  const pMax = Math.max(cap, ...priceRef.map((r) => Number(r.pricePerToken))) * 1.25 || 1;
  const eMax = Math.max(expo, spent, ...expoRef.map((r) => Number(r.reason.args?.[0] ?? 0))) * 1.25 || 1;
  const px = (v: number) => x0 + (v / pMax) * (x1 - x0);
  const ex = (v: number) => x0 + (v / eMax) * (x1 - x0);
  return (
    <Chart min={560}><svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${m.ensName}: price cap ${hbar(m.mirror.maxPricePerToken, 2)} HBAR per token, exposure cap ${hbar(m.mirror.maxExposure, 2)} HBAR`}>
      <text x={x0} y={22} className="mono" fontSize={16.9} fill={TONE.dust}>PRICE PER TOKEN</text>
      <line x1={x0} x2={x1} y1={56} y2={56} stroke={TONE.rust} strokeWidth={2} strokeDasharray="6 5" />
      <rect x={x0} y={46} width={px(cap) - x0} height={20} fill={TONE.saffron} fillOpacity={0.35} filter="url(#spray-s)" />
      <rect x={px(cap) - 5} y={26} width={10} height={60} fill={TONE.sand} filter="url(#spray-s)" />
      <text x={px(cap) + 14} y={48} fontSize={27.6} fontWeight={850} fill={TONE.sand} fontFamily={STENCIL}>{hbar(m.mirror.maxPricePerToken, 2)}</text>
      {priceRef.map((r, i) => {
        const cx = px(Number(r.pricePerToken));
        return <path key={r.hash} d={`M ${cx - 8} ${76 + i * 4} l 16 16 M ${cx + 8} ${76 + i * 4} l -16 16`} stroke={TONE.vermilion} strokeWidth={3.5} filter="url(#spray-s)" />;
      })}
      <text x={x0} y={128} className="mono" fontSize={16.9} fill={TONE.dust}>COMMITTED IN ALL</text>
      <line x1={x0} x2={x1} y1={162} y2={162} stroke={TONE.rust} strokeWidth={2} strokeDasharray="6 5" />
      <rect x={x0} y={150} width={Math.max(0, ex(spent) - x0)} height={24} fill={TONE.saffron} filter="url(#spray-s)" />
      <rect x={ex(expo) - 5} y={132} width={10} height={60} fill={TONE.sand} filter="url(#spray-s)" />
      <text x={ex(expo) + 14} y={154} fontSize={27.6} fontWeight={850} fill={TONE.sand} fontFamily={STENCIL}>{hbar(m.mirror.maxExposure, 2)}</text>
      {expoRef.map((r, i) => {
        const cx = Math.min(x1 - 10, ex(Number(r.reason.args?.[0] ?? 0)));
        return <path key={r.hash} d={`M ${cx - 8} ${180 + i * 4} l 16 16 M ${cx + 8} ${180 + i * 4} l -16 16`} stroke={TONE.vermilion} strokeWidth={3.5} filter="url(#spray-s)" />;
      })}
    </svg></Chart>
  );
}

export function MandatesPage() {
  const load = useLoad(async () => {
    const [ms, refusals] = await Promise.all([readMandates(fetch), readMandateRefusals(fetch)]);
    return { ms: ms as any[], refusals: refusals as any[] };
  });
  const d = load.data;
  const stage = (
    <>
      <section className="flex flex-col gap-3">
        <Ask>Who sets the agent's limits?</Ask>
        <Sign text="ITS HUMAN" className="h-[15vh] min-h-[70px]" />
      </section>
      <Say>Each agent bids under its human's ENS name. The human writes two caps there, and only the human's key can change them. They are copied to Hedera, and the hook inside Uniswap's auction refuses any bid over them, whatever the model asked for.</Say>
      {!d ? (load.error ? <Failed what="the mandates" error={load.error} /> : <Loading what="the mandates on ENS and Hedera" />) : d.ms.map((m) => {
        const mine = d.refusals.filter((r) => r.name === m.name);
        return (
          <section key={m.ensName} className="flex flex-col gap-3 border-t border-umber pt-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="flex min-w-0 items-end gap-1">
                <Sign text={m.ensName.split(".")[0].toUpperCase()} tone="sand" rows={7} className="h-[26px]" />
                <span className="text-[14px] tracking-wide text-sand">.{m.ensName.split(".").slice(1).join(".")}</span>
              </span>
              <span className="flex items-center gap-2 text-[12px] text-dust">ENS (Sepolia) <b className={`px-2 py-[1px] text-night ${m.inSync ? "bg-saffron" : "bg-amber"}`}>{m.inSync ? "=" : "≠"}</b> Hedera</span>
            </div>
            <Caps m={m} refused={mine} />
            <p className="text-[12px] text-dust"><span className="text-vermilion">✕</span> {mine.length} bid{mine.length === 1 ? "" : "s"} refused by the hook for breaking this mandate</p>
          </section>
        );
      })}
      <Caveat>The refused bids were scripted to show the guardrail. When the agents' models picked their own bids, none asked for more than its cap. The humans are throwaway keys, and the issuer still holds the resolver's admin roles, which anyone can see on chain. A cap changed on ENS takes about 19 minutes to reach Hedera over CCIP.</Caveat>
    </>
  );
  const paper = d ? (
    <Paper slot={`${d.ms.length} agents · ${d.refusals.length} bids refused`} led={d.ms.every((m) => m.inSync) ? "green" : "amber"} title="Mandate receipt" sub={<>ENS resolver <PLink href={`https://sepolia.etherscan.io/address/${ENS.resolver}`}>{ENS.resolver.slice(0, 10)}…</PLink> on Sepolia</>}>
      {d.ms.map((m) => (
        <div key={m.ensName}>
          <PRule />
          <PH>{m.ensName}</PH>
          <PLine k="" v="ENS · Hedera" />
          <PLine k="max price / token" v={`${hbar(BigInt(m.ens.maxPrice || 0), 2)} · ${hbar(m.mirror.maxPricePerToken, 2)}`} />
          <PLine k="max committed" v={`${hbar(BigInt(m.ens.maxExposure || 0), 2)} · ${hbar(m.mirror.maxExposure, 2)}`} />
          <PLine k="committed, standing auction" v={hbar(m.mirror.spent, 3)} />
          <PLine k="in sync" v={m.inSync ? "yes" : "change on its way"} />
        </div>
      ))}
      <PRule />
      <PH>Refused by the hook</PH>
      {d.refusals.map((r) => <PLine key={r.hash} k={<>{r.name} {r.reason.name === "PriceAboveMandate" ? "price cap" : "exposure cap"} <PLink tx={r.hash} /></>} v={`${hbar(r.pricePerToken, 2)} × ${hbar(r.amount, 2)}`} />)}
      <PFaint>Each line is a real transaction that reverted inside the unmodified Uniswap auction. {istStamp(Math.floor(Date.now() / 1000))}.</PFaint>
    </Paper>
  ) : null;
  return <Page stage={stage} paper={paper} />;
}
