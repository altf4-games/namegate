// Every page hangs off one line of LEDs: the path the money takes. The box earns, the chip signs, the servicer pays coupons on
// a schedule nobody presses, the coupons reach the lenders, whose mandates bound their agents, whose bids in the auction set
// the price of lending to the box. Then the line leaves the right edge and comes back in on the left.
import type { ReactNode } from "react";
import { LedRow, TONE } from "./led";
import { CONFIG } from "../lib/data";

export const STATIONS = [
  { key: "box", label: "Box", ask: "Is it earning right now?", side: "borrower" },
  { key: "chip", label: "Chip", ask: "Is this really one machine?", side: "borrower" },
  { key: "coupon", label: "Coupon", ask: "Did the box pay its lenders?", side: "borrower" },
  { key: "schedule", label: "Schedule", ask: "Who pressed pay?", side: "borrower" },
  { key: "mandates", label: "Mandates", ask: "Who sets the agent's limits?", side: "lenders" },
  { key: "agents", label: "Agents", ask: "Why did the agent bid that?", side: "lenders" },
  { key: "auction", label: "Auction", ask: "Who lends, and at what price?", side: "lenders" },
] as const;
export type StationKey = (typeof STATIONS)[number]["key"];

export const go = (key: string) => `#/${key === "loop" ? "" : key}`;

function RouteLine({ current, status }: { current: string; status?: Partial<Record<StationKey, "ok" | "bad" | "wait">> }) {
  return (
    <nav aria-label="Pages along the money's path" className="relative -mx-5 select-none overflow-x-auto overflow-y-hidden px-5 md:mx-0 md:px-0">
      <div className="min-w-[620px]">
      <div className="flex items-end justify-between gap-2 px-1 pb-1 font-mono text-[11px] uppercase tracking-[0.18em] text-dust">
        <span className="hidden sm:inline">from the auction →</span>
        <span className="hidden md:inline">the borrower</span>
        <span className="hidden md:inline">the lenders</span>
        <span className="hidden sm:inline">→ back to the box</span>
      </div>
      <div className="relative h-[54px]">
        <LedRow tone="rust" className="absolute left-0 right-0 top-[14px] h-[5px]" />
        <ol className="absolute inset-0 flex justify-around">
          {STATIONS.map((s) => {
            const on = s.key === current;
            const st = status?.[s.key];
            const dot = st === "bad" ? TONE.vermilion : st === "wait" ? "transparent" : TONE.saffron;
            return (
              <li key={s.key} className="flex flex-col items-center">
                <a href={go(s.key)} title={s.ask} aria-current={on ? "page" : undefined} className="group flex flex-col items-center gap-[6px] focus-visible:outline-none">
                  <svg width="34" height="34" viewBox="-17 -17 34 34" className="overflow-visible">
                    <rect x={on ? -12 : -8} y={on ? -12 : -8} width={on ? 24 : 16} height={on ? 24 : 16} fill={on ? dot : "#202523"} stroke={on ? "none" : st === "wait" ? TONE.rust : "#2a302d"} strokeWidth={2} />
                  </svg>
                  <span className={`font-mono text-[12px] font-bold uppercase tracking-[0.14em] md:text-[13px] ${on ? "text-sand" : "text-dust group-hover:text-sand"}`}>{s.label}</span>
                </a>
              </li>
            );
          })}
        </ol>
      </div>
      </div>
    </nav>
  );
}

export function Shell({ current, children, status }: { current: string; children: ReactNode; status?: Partial<Record<StationKey, "ok" | "bad" | "wait">> }) {
  return (
    <div className="mx-auto flex min-h-screen max-w-[1500px] flex-col overflow-x-hidden px-5 pb-8 pt-4 md:px-10">
      <header className="mb-8 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <a href={go("loop")} className="w-fit font-mono text-[18px] font-extrabold uppercase leading-none tracking-[0.2em] text-sand hover:text-saffron" aria-label="Box Bond: the whole loop">
            Box Bond<span className="ml-3 font-text text-[13px] font-normal tracking-[0.3em] text-dust">the whole loop</span>
          </a>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 font-mono text-[12px] uppercase tracking-[0.14em] text-dust">
            <span className="flex items-center gap-2" aria-label="which bond the pages show">
              bond
              <a href={`./${go(current)}`} aria-current={CONFIG.bond === "second" ? "true" : undefined} className={CONFIG.bond === "second" ? "font-bold text-sand" : "hover:text-sand"}>second · live</a>
              <a href={`./?bond=first${go(current)}`} aria-current={CONFIG.bond === "first" ? "true" : undefined} className={CONFIG.bond === "first" ? "font-bold text-sand" : "hover:text-sand"}>first · matured</a>
            </span>
            <a href="https://namegate.vercel.app/" target="_blank" rel="noopener" className="group flex items-center gap-2 hover:text-sand">
              <span className="h-[8px] w-[8px] bg-saffron" aria-hidden />compliance layer: <b className="text-sand group-hover:text-saffron">NameGate ↗</b>
            </a>
          </div>
        </div>
        <RouteLine current={current} status={status} />
      </header>
      <main className="flex-1">{children}</main>
      <footer className="mt-12 flex flex-wrap justify-between gap-3 border-t border-umber pt-4 font-mono text-[12px] text-dust">
        <a className="hover:text-sand" href="https://github.com/altf4-games/namegate/tree/agentic-markets" target="_blank" rel="noopener">source · branch agentic-markets ↗</a>
        <a className="hover:text-sand" href="https://namegate.vercel.app/" target="_blank" rel="noopener">NameGate, the compliance layer underneath ↗</a>
        <span>read live from Hedera testnet and Sepolia (ENS) · times in IST</span>
      </footer>
    </div>
  );
}
