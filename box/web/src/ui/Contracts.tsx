import { useLoad } from "../lib/useLoad";

type Chain = 296 | 11155111;
type Row = { name: string; does: string; address: string; chain: Chain; kind: "mine" | "uniswap" | "namegate" | "third" };
type Group = { title: string; sub: string; link?: { href: string; label: string }; rows: Row[] };

/** Every contract the pages read, grouped by who wrote it. Verification is asked of Sourcify live, from the browser. */
export const GROUPS: Group[] = [
  {
    title: "Box Bond, second bond (live)",
    sub: "written for this build; the same chip, pledged again after the first bond matured",
    rows: [
      { name: "TpmTrust", does: "checks the chip's certificate, binds its key, one pledge per chip; names the registry before it", address: "0x5794703aa6004f23cf86ff89004b0d73bc16896d", chain: 296, kind: "mine" },
      { name: "BondServicer", does: "chip-signed batches in, reserve, scheduled coupons out", address: "0xc88400a0b4b93f885b5b679be10c7e0baed00dc4", chain: 296, kind: "mine" },
      { name: "FeeVault", does: "pays the scheduler so fees never touch the reserve", address: "0x40a3755abaf628aa6a024d830fa138074fc48082", chain: 296, kind: "mine" },
      { name: "RevenueBackedHook", does: "the second auction's hook: caps lending at signed revenue", address: "0xa3eab37886eed962e4a354777662c2e4307237e0", chain: 296, kind: "mine" },
    ],
  },
  {
    title: "Box Bond, first bond (matured)",
    sub: "four coupons, one missed on purpose; open with ?bond=first",
    rows: [
      { name: "TpmTrust", does: "the first registry: the chip was pledged here first", address: "0x52fac6f5cff99321e62156c7242dee60f1e90297", chain: 296, kind: "mine" },
      { name: "BondServicer", does: "paid, missed, paid short, then cleared its arrears", address: "0x1349632fef7db1070061e5d76c3d2bcff52ecef6", chain: 296, kind: "mine" },
      { name: "FeeVault", does: "paid the scheduler for the first bond", address: "0xf582414b85430cc37d14ee4c07c81bc9afb4c597", chain: 296, kind: "mine" },
      { name: "RevenueBackedHook", does: "the first standing auction's hook", address: "0xecdf594c84548e3056d393b3ae035568715f99c5", chain: 296, kind: "mine" },
      { name: "MandateValidationHook", does: "earlier auctions' hook: each agent's ENS caps", address: "0xbb1ffd58d4c4a464757e93084cf31ad0238e30f3", chain: 296, kind: "mine" },
    ],
  },
  {
    title: "Agents' limits",
    sub: "written for this build, shared by both bonds",
    rows: [
      { name: "MandateMirror", does: "the agents' ENS caps, as copied to Hedera", address: "0x8c7040cf43dc54f99885014bed3dc6e792adea4a", chain: 296, kind: "mine" },
      { name: "MandateBeacon", does: "reads caps from ENS and sends them over CCIP", address: "0x89bcc0c96ddbde895f5368022cf79bd5767eac89", chain: 11155111, kind: "mine" },
    ],
  },
  {
    title: "Uniswap CCA",
    sub: "Uniswap's code, unmodified, deployed by me on Hedera",
    rows: [
      { name: "Auction factory", does: "continuous-clearing-auction, built from Uniswap's repo", address: "0x0fcbbe9a054c87c571664db26e488f3f78cfcede", chain: 296, kind: "uniswap" },
      { name: "Second auction", does: "sells the bond against the second bond's signed revenue; the clearing price is the rate", address: "0x9e3b7684b27a780f7e71421123a6c9656c052b97", chain: 296, kind: "uniswap" },
      { name: "First standing auction", does: "sold the bond against the first bond's revenue", address: "0x901f4748815dd5ea1efa824b31a2ba4e5c65a212", chain: 296, kind: "uniswap" },
    ],
  },
  {
    title: "NameGate",
    sub: "the compliance layer this builds on (ETHOnline 2026)",
    link: { href: "https://namegate.vercel.app/", label: "open NameGate" },
    rows: [
      { name: "Beacon", does: "reads KYC from ENS names, sends it over CCIP", address: "0x8eac059e7d80f5635094f5c3313e4361d2594d63", chain: 11155111, kind: "namegate" },
      { name: "Mirror", does: "who may hold the bond: agents, seller, auction", address: "0x0c6d0baefea27abac132900cf6ce93db44e201c4", chain: 296, kind: "namegate" },
      { name: "Coupon distributor", does: "pays each coupon on to the bondholders", address: "0xb4df646f3078e8f10a043e032cbe04cfa839df39", chain: 296, kind: "namegate" },
      { name: "Bond (ATS)", does: "the NGB bond itself, Asset Tokenization Studio", address: "0xa63036a8d19b2cb75d0358e4970ca807585e9446", chain: 296, kind: "third" },
    ],
  },
  {
    title: "Others",
    sub: "deployed by someone else",
    rows: [
      { name: "ERC-8004 IdentityRegistry", does: "the box and both lenders hold an id here", address: "0x8004a818bfb912233c491871b3d84c89a494bd9e", chain: 296, kind: "third" },
    ],
  },
];

const explorer = (r: Row) => (r.chain === 296 ? `https://hashscan.io/testnet/contract/${r.address}` : `https://sepolia.etherscan.io/address/${r.address}#code`);
const chainName = (c: Chain) => (c === 296 ? "Hedera testnet" : "Sepolia");

type Status = "verified" | "unverified" | "unchecked";

async function sourcify(r: Row): Promise<Status> {
  try {
    const res = await fetch(`https://sourcify.dev/server/v2/contract/${r.chain}/${r.address}`);
    if (!res.ok) return res.status === 404 ? "unverified" : "unchecked";
    const j = await res.json();
    return j.match ? "verified" : "unverified";
  } catch {
    return "unchecked";
  }
}

async function readAll(): Promise<Record<string, Status>> {
  const rows = GROUPS.flatMap((g) => g.rows);
  const out = await Promise.all(rows.map(sourcify));
  return Object.fromEntries(rows.map((r, i) => [r.address, out[i]]));
}

function Badge({ row, status }: { row: Row; status?: Status }) {
  const base = "shrink-0 px-2 py-[2px] text-[11px] uppercase tracking-[0.12em]";
  if (row.kind === "third") return <span className={`${base} border border-rust text-dust`}>third-party</span>;
  if (!status) return <span className={`${base} border border-rust text-rust`}>checking</span>;
  if (status === "verified") return <span className={`${base} bg-saffron font-bold text-night`}>verified</span>;
  if (status === "unverified") return <span className={`${base} bg-vermilion font-bold text-night`}>not verified</span>;
  return <span className={`${base} border border-rust text-dust`}>unchecked</span>;
}

export function Contracts() {
  const st = useLoad(readAll);
  return (
    <section aria-label="Contracts" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[13px] font-bold uppercase tracking-[0.16em] text-sand">The contracts</h2>
        <span className="text-[12px] text-dust">verified source checked live on Sourcify, which HashScan reads</span>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        {[GROUPS.slice(0, 3), GROUPS.slice(3)].map((col, ci) => (
          <div key={ci} className="flex flex-col gap-6">
            {col.map((g) => (
              <div key={g.title} className="flex flex-col gap-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[12px] uppercase tracking-[0.14em]"><b className="text-sand">{g.title}</b> <span className="text-dust">· {g.sub}</span></span>
                  {g.link && <a className="tx mono text-[12px]" href={g.link.href} target="_blank" rel="noopener">{g.link.label} ↗</a>}
                </div>
                <ul className="border border-umber">
                  {g.rows.map((r, i) => (
                    <li key={r.address} className={i ? "border-t border-umber" : ""}>
                      <a href={explorer(r)} target="_blank" rel="noopener" className="group flex flex-col gap-1 bg-soot px-3 py-[10px] hover:bg-umber/60">
                        <span className="flex items-center justify-between gap-3">
                          <span className="text-[14px] font-bold text-sand group-hover:text-saffron">{r.name}</span>
                          <span className="flex items-center gap-2"><Badge row={r} status={st.data?.[r.address]} /><span className="text-[13px] text-dust" aria-hidden>↗</span></span>
                        </span>
                        <span className="text-[12px] leading-snug text-dust">{r.does}</span>
                        <span className="flex items-center justify-between gap-3 font-mono text-[12px]">
                          <span className="text-sand/80">{r.address.slice(0, 6)}…{r.address.slice(-4)}</span>
                          <span className="text-dust">{chainName(r.chain)}</span>
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
