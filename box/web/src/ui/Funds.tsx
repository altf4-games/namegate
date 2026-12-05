import { useLoad } from "../lib/useLoad";
import { CONFIG, LENDERS, readFunds, fundWarnings, hbar } from "../lib/data";

type Fund = { name: string; account: string; role: string; hbar: bigint | null; usdc: bigint | null; hbarFloor: bigint; usdcFloor: bigint | null; status: "ok" | "low" | "unknown"; note: string };

const ACCOUNTS = [
  { name: "the box", account: CONFIG.boxAccount, role: "box" },
  { name: "fee vault", account: CONFIG.vault, role: "vault" },
  ...LENDERS.map((l) => ({ name: l.name, account: l.account, role: "lender" })),
];

const usd = (v: bigint) => (Number(v) / 1e6).toFixed(2);
const scan = (a: string) => `https://hashscan.io/testnet/${a.startsWith("0x") ? "contract" : "account"}/${a}`;

/** The accounts that keep the bond running, each against the floor below which it stops doing its job. */
export function Funds() {
  const f = useLoad(() => readFunds(fetch, CONFIG.mirror, ACCOUNTS) as Promise<Fund[]>, 60000);
  const rows = f.data ?? [];
  const warnings: string[] = f.data ? fundWarnings(f.data) : [];
  return (
    <section aria-label="Accounts that keep it running" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[13px] font-bold uppercase tracking-[0.16em] text-sand">What keeps it running</h2>
        <span className="text-[12px] text-dust">balances read from the mirror node every minute; floors are mine, from measured costs</span>
      </div>
      {warnings.length > 0 && (
        <ul className="border-2 border-vermilion bg-soot px-3 py-2 text-[13px] text-vermilion">
          {warnings.map((w) => <li key={w}>{w}</li>)}
        </ul>
      )}
      <ul className="grid gap-[1px] border border-umber bg-umber sm:grid-cols-2 lg:grid-cols-4">
        {(rows.length ? rows : ACCOUNTS.map((a) => ({ ...a, status: undefined }) as unknown as Fund)).map((r) => (
          <li key={r.account} className="bg-soot">
            <a href={scan(r.account)} target="_blank" rel="noopener" className="flex h-full flex-col gap-1 px-3 py-[10px] hover:bg-umber/60">
              <span className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-bold text-sand">{r.name}</span>
                <span className={`h-3 w-3 flex-none ${r.status === "ok" ? "bg-saffron" : r.status === "low" ? "bg-vermilion" : r.status === "unknown" ? "bg-amber" : "bg-[#2b312e]"}`} aria-label={r.status ?? "reading"} />
              </span>
              <span className="font-mono text-[13px] text-sand">
                {r.hbar === null || r.hbar === undefined ? "not read" : `${hbar(r.hbar, 2)} HBAR`}
                {r.usdcFloor !== null && r.usdc !== null && r.usdc !== undefined ? ` · ${usd(r.usdc)} USDC` : ""}
              </span>
              <span className="text-[12px] leading-snug text-dust">
                {r.hbarFloor !== undefined ? `floor ${hbar(r.hbarFloor, 0)} HBAR${r.usdcFloor ? ` and ${usd(r.usdcFloor)} USDC` : ""}` : "reading"}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
