import { Sign, TONE } from "../ui/led";
import { Ask, Say, Fold, Caveat, Tx, Ext, Loading, Failed } from "../ui/bits";
import { shortRefusal } from "../ui/refusal";
import { useLoad } from "../lib/useLoad";
import { readMandates, readMandateRefusals, reasonWords, ENS, hbar, istStamp } from "../lib/data";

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
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${m.ensName}: price cap ${hbar(m.mirror.maxPricePerToken, 2)} HBAR per token, exposure cap ${hbar(m.mirror.maxExposure, 2)} HBAR`}>
      <text x={x0} y={22} className="mono" fontSize={12.5} fill={TONE.dust}>PRICE PER TOKEN</text>
      <line x1={x0} x2={x1} y1={56} y2={56} stroke={TONE.rust} strokeWidth={2} strokeDasharray="6 5" />
      <rect x={x0} y={46} width={px(cap) - x0} height={20} fill={TONE.saffron} fillOpacity={0.35} filter="url(#spray-s)" />
      <rect x={px(cap) - 5} y={26} width={10} height={60} fill={TONE.sand} filter="url(#spray-s)" />
      <text x={px(cap) + 14} y={48} fontSize={24} fontWeight={850} fill={TONE.sand} fontFamily={STENCIL}>{hbar(m.mirror.maxPricePerToken, 2)}</text>
      {priceRef.map((r, i) => {
        const cx = px(Number(r.pricePerToken));
        return <path key={r.hash} d={`M ${cx - 8} ${76 + i * 4} l 16 16 M ${cx + 8} ${76 + i * 4} l -16 16`} stroke={TONE.vermilion} strokeWidth={3.5} filter="url(#spray-s)" />;
      })}
      <text x={x0} y={128} className="mono" fontSize={12.5} fill={TONE.dust}>COMMITTED IN ALL</text>
      <line x1={x0} x2={x1} y1={162} y2={162} stroke={TONE.rust} strokeWidth={2} strokeDasharray="6 5" />
      <rect x={x0} y={150} width={Math.max(0, ex(spent) - x0)} height={24} fill={TONE.saffron} filter="url(#spray-s)" />
      <rect x={ex(expo) - 5} y={132} width={10} height={60} fill={TONE.sand} filter="url(#spray-s)" />
      <text x={ex(expo) + 14} y={154} fontSize={24} fontWeight={850} fill={TONE.sand} fontFamily={STENCIL}>{hbar(m.mirror.maxExposure, 2)}</text>
      {expoRef.map((r, i) => {
        const cx = Math.min(x1 - 10, ex(Number(r.reason.args?.[0] ?? 0)));
        return <path key={r.hash} d={`M ${cx - 8} ${180 + i * 4} l 16 16 M ${cx + 8} ${180 + i * 4} l -16 16`} stroke={TONE.vermilion} strokeWidth={3.5} filter="url(#spray-s)" />;
      })}
    </svg>
  );
}

export function MandatesPage() {
  const load = useLoad(async () => {
    const [ms, refusals] = await Promise.all([readMandates(fetch), readMandateRefusals(fetch)]);
    return { ms: ms as any[], refusals: refusals as any[] };
  });
  const d = load.data;
  return (
    <div className="flex flex-col gap-9">
      <section className="flex flex-col gap-3">
        <Ask>Who sets the agent's limits?</Ask>
        <Sign text="ITS HUMAN" className="h-[19vh] min-h-[100px]" />
      </section>
      <Say>Each agent bids under its human's ENS name. The human writes two caps there, and only the human's key can change them. They are copied to Hedera, and the hook inside Uniswap's auction refuses any bid over them, whatever the model asked for.</Say>
      {!d ? (load.error ? <Failed what="the mandates" error={load.error} /> : <Loading what="the mandates on ENS and Hedera" />) : (
        <>
          {d.ms.map((m) => {
            const mine = d.refusals.filter((r) => r.name === m.name);
            return (
              <section key={m.ensName} className="flex flex-col gap-3 border-t border-umber pt-5">
                <div className="flex flex-wrap items-end justify-between gap-4">
                  <Sign text={m.ensName.toUpperCase()} tone="sand" className="h-[38px]" />
                  <div className="flex items-center gap-3 font-mono text-[13px]">
                    <span className="text-dust">written on ENS, Sepolia</span>
                    <Sign text={m.inSync ? "=" : "≠"} tone={m.inSync ? "saffron" : "vermilion"} className="h-[30px]" label={m.inSync ? "in sync" : "a change is on its way"} />
                    <span className="text-dust">enforced on Hedera</span>
                  </div>
                </div>
                <Caps m={m} refused={mine} />
                <div className="flex flex-wrap gap-x-8 gap-y-2">
                  {mine.slice(0, 6).map((r) => (
                    <span key={r.hash} className="font-mono text-[13px]"><span className="text-vermilion">{shortRefusal(r.reason)}</span> {hbar(r.pricePerToken, 2)}/token, {hbar(r.amount, 3)} HBAR · <Tx hash={r.hash} /></span>
                  ))}
                </div>
              </section>
            );
          })}
        </>
      )}
      <Caveat>The refused bids were scripted to show the guardrail. When the agents' models picked their own bids, none asked for more than its cap. The humans are throwaway keys, and the issuer still holds the resolver's admin roles, which anyone can see on chain. A cap changed on ENS takes about 19 minutes to reach Hedera over CCIP.</Caveat>
      {d && (
        <Fold title="The records and every refusal">
          <ul className="grid gap-1">
            {d.ms.map((m) => <li key={m.ensName}>{m.ensName} · mandate.max-price {m.ens.maxPrice || "unset"} · mandate.max-exposure {m.ens.maxExposure || "unset"} (tinybar) · committed {hbar(m.mirror.spent, 3)} HBAR</li>)}
            {d.refusals.map((r) => <li key={r.hash}>{r.name} · {reasonWords(r.reason)} · {istStamp(r.atS)} · <Tx hash={r.hash} /></li>)}
          </ul>
          <p className="mt-2">resolver <Ext href={`https://sepolia.etherscan.io/address/${ENS.resolver}`}>{ENS.resolver.slice(0, 10)}… on Sepolia ↗</Ext></p>
        </Fold>
      )}
    </div>
  );
}
