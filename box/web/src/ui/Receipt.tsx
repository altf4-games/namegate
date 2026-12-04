// The machine's printed receipt from the first dashboard, kept: thermal paper with a torn edge, printed from the same live data.
import { useMemo, type ReactNode } from "react";
import { CONFIG, hbar, istStamp, istTime, shortId, type Quote } from "../lib/data";

function tear(seedN = 7, w = 460, step = 9) {
  let seed = seedN;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pts = ["0 0", "100% 0"];
  for (let x = w; x >= 0; x -= step) pts.push(`${x}px calc(100% - ${rnd() < 0.5 ? 0 : 5 + Math.floor(rnd() * 4)}px)`);
  return `polygon(${pts.join(", ")})`;
}

const Line = ({ k, v, cls = "" }: { k: ReactNode; v: ReactNode; cls?: string }) => (
  <p className={`flex justify-between gap-4 ${cls}`}><span>{k}</span><span className="whitespace-nowrap text-right">{v}</span></p>
);
const Rule = () => <hr className="my-3 border-0 border-t-2 border-dashed border-[#80847a]" />;
const H = ({ children }: { children: ReactNode }) => <h3 className="mb-1 text-[12px] font-extrabold uppercase tracking-[0.12em]">{children}</h3>;

export function Receipt({ v, quote, now }: { v: any; quote: Quote; now: number }) {
  const clip = useMemo(() => tear(), []);
  const c = v.chain;
  const disc = quote?.rescue ? Number(quote.rescue.discountBps) / 100 : 0;
  return (
    <div className="min-w-0">
      <div className="relative z-[2] flex h-11 items-center gap-3 border-2 border-umber bg-[#060807] px-3">
        <span className={`h-3 w-3 ${v.presence.status === "online" ? "bg-saffron" : "bg-vermilion"}`} />
        <span className="text-[12px] uppercase tracking-[0.08em] text-[#9aa095]">{v.presence.status === "online" ? `box online · printed ${istTime(now)}` : `box silent since ${istStamp(v.presence.lastSeen)}`}</span>
      </div>
      <div className="relative mx-3 -mt-[2px] bg-paper px-6 pb-12 pt-6 text-[13px] leading-[1.55] text-ink" style={{ clipPath: clip }}>
        <span className="block text-[15px] font-extrabold uppercase tracking-[0.06em]">Box Bond</span>
        <p className="text-[#5d6158]">Dell OptiPlex 7040 with a Nuvoton TPM 2.0</p>
        <Rule />
        <H>The coupons</H>
        <Line k="paid" v={`${String(c.couponsDone)} of ${String(c.couponCount)}`} />
        <Line k="to bondholders" v={`${hbar(c.totalToDistributor)} HBAR`} cls="text-[15px] sm:text-[18px] font-extrabold" />
        <Line k="reserve now" v={`${hbar(c.reserve)} HBAR`} />
        {c.arrears > 0n && <Line k="arrears" v={`${hbar(c.arrears)} HBAR`} />}
        <Rule />
        <H>What a call costs</H>
        <Line k="price per call" v={quote ? `${hbar(BigInt(quote.payment.amountTinybar))} HBAR` : "box did not answer"} />
        <Line k="rescue discount" v={disc > 0 ? <b className="border-2 border-current px-1">{disc}% OFF</b> : "none"} cls={disc > 0 ? "" : "text-[#80847a]"} />
        <Rule />
        <H>The chip</H>
        <Line k="endorsement key" v={shortId(CONFIG.ekHash)} />
        <Line k="pledged to one bond" v={c.chipPledged ? "yes" : "no"} />
        <Line k="batches signed" v={String(v.batches.length)} />
        <Rule />
        <H>Who paid lately</H>
        {v.revenue.slice(0, 5).map((r: any, i: number) => <Line key={i} k={`${r.payer} ${istTime(r.at).replace(" IST", "")}`} v={hbar(r.amountTinybar)} cls={i > 2 ? "text-[#5d6158]" : ""} />)}
        <p className="mt-1 text-[#80847a]">{v.distinctPayers} distinct payers; most are mine.</p>
        <p className="mt-5 text-center tracking-[0.3em] text-[#5d6158]">- - - - - - - - - - - -</p>
      </div>
    </div>
  );
}
