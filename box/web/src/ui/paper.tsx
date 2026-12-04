// The thermal receipt from the first dashboard: every page prints its exact numbers and links on one, beside the picture.
import { useMemo, type ReactNode } from "react";

function tear(seedN: number, w = 520, step = 9) {
  let seed = seedN;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pts = ["0 0", "100% 0"];
  for (let x = w; x >= 0; x -= step) pts.push(`${x}px calc(100% - ${rnd() < 0.5 ? 0 : 5 + Math.floor(rnd() * 4)}px)`);
  return `polygon(${pts.join(", ")})`;
}

/** The slot the paper comes out of, with the machine's LED, then the paper. */
export function Paper({ slot, led = "green", title, sub, children, seed = 7 }: { slot: ReactNode; led?: "green" | "amber" | "red" | "off"; title: string; sub?: ReactNode; children: ReactNode; seed?: number }) {
  const clip = useMemo(() => tear(seed), [seed]);
  const ledCls = { green: "bg-saffron", amber: "bg-amber", red: "bg-vermilion", off: "bg-[#2b312e]" }[led];
  return (
    <div className="min-w-0">
      <div className="relative z-[2] flex min-h-11 items-center gap-3 border-2 border-umber bg-[#060807] px-3 py-2">
        <span className={`h-3 w-3 flex-none ${ledCls}`} />
        <span className="text-[12px] uppercase tracking-[0.08em] text-[#9aa095]">{slot}</span>
      </div>
      <div className="paper relative mx-2 -mt-[2px] bg-paper px-5 pb-12 pt-6 text-[13px] leading-[1.55] text-ink sm:mx-3 sm:px-6" style={{ clipPath: clip }}>
        <span className="block text-[15px] font-extrabold uppercase tracking-[0.06em]">{title}</span>
        {sub ? <p className="text-[#5d6158]">{sub}</p> : null}
        {children}
        <p className="mt-5 text-center tracking-[0.3em] text-[#5d6158]">- - - - - - - - - - - -</p>
      </div>
    </div>
  );
}

export const PLine = ({ k, v, cls = "" }: { k: ReactNode; v?: ReactNode; cls?: string }) => (
  <p className={`flex justify-between gap-4 ${cls}`}><span className="min-w-0 break-words">{k}</span>{v !== undefined ? <span className="whitespace-nowrap text-right">{v}</span> : null}</p>
);
export const PRule = () => <hr className="my-3 border-0 border-t-2 border-dashed border-[#80847a]" />;
export const PH = ({ children }: { children: ReactNode }) => <h3 className="mb-1 text-[12px] font-extrabold uppercase tracking-[0.12em]">{children}</h3>;
export const PFaint = ({ children }: { children: ReactNode }) => <p className="text-[#80847a]">{children}</p>;
export const PStamp = ({ children }: { children: ReactNode }) => <b className="border-2 border-current px-1 tracking-[0.08em]">{children}</b>;

const scan = (kind: string, id: string) => `https://hashscan.io/testnet/${kind}/${id}`;
/** A link printed on the paper: dark ink, underlined. */
export function PLink({ href, tx, addr, children }: { href?: string; tx?: string; addr?: string; children?: ReactNode }) {
  const url = href ?? (tx ? scan("transaction", tx) : addr ? scan(addr.startsWith("0.0.") ? "account" : "contract", addr) : "#");
  return <a href={url} target="_blank" rel="noopener" className="underline decoration-1 underline-offset-2 hover:text-[#5d6158]">{children ?? (tx ? "tx" : `${addr?.slice(0, 8)}…`)}</a>;
}

/** The page: the picture on the left, the receipt on the right; stacked on a phone. */
export function Page({ stage, paper }: { stage: ReactNode; paper: ReactNode }) {
  return (
    <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="flex min-w-0 flex-col gap-8">{stage}</div>
      <aside className="min-w-0 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">{paper}</aside>
    </div>
  );
}

/** A chart that keeps its proportions: on a narrow screen it scrolls sideways instead of shrinking its labels away. */
export function Chart({ children, min = 680 }: { children: ReactNode; min?: number }) {
  return (
    <div className="-mx-5 overflow-x-auto px-5 md:mx-0 md:px-0">
      <div style={{ minWidth: min }}>{children}</div>
    </div>
  );
}
