import { Sign, LedRow, TONE } from "../ui/led";
import front from "../../../dashboard/img/front.png";
import fan from "../../../dashboard/img/fan.png";
import back from "../../../dashboard/img/back.png";
import board from "../../../dashboard/img/board.png";
import { Say, Caveat } from "../ui/bits";
import { Receipt } from "../ui/Receipt";
import { Contracts } from "../ui/Contracts";
import { Funds } from "../ui/Funds";
import { STATIONS, go } from "../ui/shell";
import { useLoad, useNow } from "../lib/useLoad";
import { CONFIG, readChain, readTopic, deriveView, readSchedule, readAuctionState, readMandates, readCertificate, readQuote, hbar } from "../lib/data";

type Answer = { word: string; tone: "saffron" | "vermilion" | "sand" | "amber"; sub: string; ok: boolean | null };

export function Loop() {
  const view = useLoad(async () => { const [c, e] = await Promise.all([readChain(fetch), readTopic(fetch, CONFIG, 100, 2)]); return deriveView(c, e, null, Math.floor(Date.now() / 1000)) as any; }, 30000);
  const sched = useLoad(() => readSchedule(fetch, CONFIG.mirror, CONFIG.servicer) as Promise<any>);
  const auc = useLoad(() => readAuctionState(fetch) as Promise<any>, 30000);
  const man = useLoad(() => readMandates(fetch) as Promise<any[]>);
  const cert = useLoad(() => readCertificate(fetch, CONFIG.mirror, CONFIG.trust) as Promise<any>);
  const quote = useLoad(readQuote, 30000);
  const now = useNow();
  const v = view.data, c = v?.chain;

  const wait: Answer = { word: "…", tone: "sand", sub: "reading", ok: null };
  const A: Record<string, Answer> = {
    box: v ? (v.presence.status === "online" ? { word: "ONLINE", tone: "saffron", sub: `${v.revenue.length} paid calls lately`, ok: true } : { word: "OFFLINE", tone: "vermilion", sub: "heartbeat stopped", ok: false }) : wait,
    chip: c ? { word: c.chipPledged ? "PLEDGED" : "NOT PLEDGED", tone: c.chipPledged ? "saffron" : "vermilion", sub: cert.data ? `${cert.data.issuer.CN}` : "Nuvoton TPM", ok: c.chipPledged } : wait,
    coupon: c ? { word: v.verdict, tone: ["MATURED", "COVERED"].includes(v.verdict) ? "saffron" : v.verdict === "SHORT" ? "sand" : "vermilion", sub: `${hbar(c.totalToDistributor, 2)} HBAR paid out`, ok: ["MATURED", "COVERED", "SHORT"].includes(v.verdict) } : wait,
    schedule: sched.data ? { word: "NO ONE", tone: "saffron", sub: `${sched.data.ticks.filter((t: any) => t.lateS === 0).length} of ${sched.data.ticks.length} on the second`, ok: true } : wait,
    mandates: man.data ? { word: man.data.every((m) => m.inSync) ? "IN SYNC" : "SYNCING", tone: man.data.every((m) => m.inSync) ? "saffron" : "sand", sub: `${man.data.length} ENS names`, ok: true } : wait,
    agents: { word: "2 AGENTS", tone: "saffron", sub: "ERC-8004 #250 #249", ok: true },
    auction: auc.data ? { word: hbar(auc.data.clearingPerToken, 2), tone: "amber", sub: `HBAR/token · room ${hbar(auc.data.room, 2)}`, ok: true } : wait,
  };

  return (
    <div className="flex flex-col gap-10">
      <section className="grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_420px]">
        <div className="flex min-w-0 flex-col gap-5">
          <Sign text="BOX BOND" tone="sand" className="h-[13vh] min-h-[80px]" />
          <Say className="text-[17px]">A PC with a TPM chip borrowed money. AI lenders set its rate in a Uniswap auction on Hedera. The chip signs what the box earns, and the bond pays its lenders on a schedule nobody presses.</Say>
          <p className="text-[13px] text-dust">Follow the line: each stop answers one question, live from the chain.</p>
          <figure className="mt-2 flex flex-col gap-2">
            {/* All four photos in one strip whose height follows its width, so the hero fits one screen. */}
            <div className="grid aspect-[4.6/1] grid-cols-[0.88fr_2.43fr_1.07fr] gap-[6px]">
              <a href={go("box")} className="min-h-0 overflow-hidden"><img src={fan} alt="The box's blower fan, rendered as LED dots" className="h-full w-full object-cover" /></a>
              <a href={go("box")} className="flex min-h-0 flex-col gap-[6px] overflow-hidden">
                <img src={front} alt="The front of the OptiPlex, rendered as LED dots" className="min-h-0 w-full flex-[336] object-cover" />
                <img src={back} alt="The back of the OptiPlex, rendered as LED dots" className="min-h-0 w-full flex-[240] object-cover" />
              </a>
              <a href={go("chip")} className="min-h-0 overflow-hidden"><img src={board} alt="Inside the box: the OptiPlex board, rendered as LED dots" className="h-full w-full object-cover" /></a>
            </div>
            <figcaption className="text-[12px] text-dust">The borrower: a Dell OptiPlex 7040. Its blower, front, back, and the motherboard that carries the TPM chip.</figcaption>
          </figure>
        </div>
        {v ? <Receipt v={v} quote={quote.data} now={now} /> : null}
      </section>

      <section aria-label="The loop, live" className="relative py-6">
        <LedRow className="absolute left-0 right-0 top-[64px] hidden h-[8px] md:block" />
        <ol className="relative grid grid-cols-2 gap-x-4 gap-y-10 sm:grid-cols-4 md:grid-cols-7">
          {STATIONS.map((s, i) => {
            const a = A[s.key];
            const col = a.ok === false ? TONE.vermilion : a.ok === null ? "transparent" : TONE.saffron;
            return (
              <li key={s.key}>
                <a href={go(s.key)} className="group flex flex-col items-center gap-3 text-center">
                  <span className="text-[11px] uppercase tracking-[0.14em] text-dust">{i < 4 ? "borrower" : "lenders"}</span>
                  <svg width="56" height="56" viewBox="-28 -28 56 56" className="overflow-visible transition-transform group-hover:scale-110">
                    <rect x={-18} y={-18} width={36} height={36} fill={a.ok === null ? "#202523" : col} stroke={a.ok === null ? TONE.rust : "none"} strokeWidth={2} />
                  </svg>
                  <span className="font-mono text-[15px] font-bold tracking-[0.12em] uppercase leading-none text-sand group-hover:text-saffron">{s.label}</span>
                  <span className="text-[12px] leading-tight text-dust">{s.ask}</span>
                  <Sign text={a.word} tone={a.tone} bare={a.ok === null} rows={7} className="mt-1 h-[21px]" />
                  <span className="font-mono text-[12px] text-dust">{a.sub}</span>
                </a>
              </li>
            );
          })}
        </ol>
      </section>

      <Funds />
      <Contracts />

      <Caveat>Everything on these pages is read live from Hedera testnet and Sepolia, in your browser. The revenue so far comes from accounts I control, and each page says what its piece does not prove.</Caveat>
    </div>
  );
}
