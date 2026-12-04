import type { ReactNode } from "react";

export const hashscan = (kind: "transaction" | "contract" | "account" | "topic", id: string) => `https://hashscan.io/testnet/${kind}/${id}`;

export function Tx({ hash, children }: { hash: string; children?: ReactNode }) {
  return <a className="tx mono text-[13px]" href={hashscan("transaction", hash)} target="_blank" rel="noopener">{children ?? "tx ↗"}</a>;
}

export function Addr({ id, children }: { id: string; children?: ReactNode }) {
  const kind = id.startsWith("0.0.") ? "account" : "contract";
  return <a className="tx mono text-[13px]" href={hashscan(kind, id)} target="_blank" rel="noopener">{children ?? `${id.slice(0, 8)}…${id.slice(-4)}`}</a>;
}

export function Ext({ href, children }: { href: string; children: ReactNode }) {
  return <a className="tx mono text-[13px]" href={href} target="_blank" rel="noopener">{children}</a>;
}

/** The page's question, small, above its answer on an LED sign. */
export function Ask({ children }: { children: ReactNode }) {
  return <p className="text-[12px] uppercase tracking-[0.14em] text-dust">{children}</p>;
}

/** One sentence under the answer. */
export function Say({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <p className={`max-w-[62ch] text-[16px] leading-snug text-sand ${className}`}>{children}</p>;
}

/** The exact numbers and links, folded away until someone asks for them. */
export function Fold({ title, children, open = false }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="group border-t border-umber py-3" open={open}>
      <summary className="flex items-center gap-3 text-[12px] uppercase tracking-[0.14em] text-dust hover:text-sand">
        <span className="fold-mark inline-block transition-transform">▸</span>
        {title}
      </summary>
      <div className="pt-3 font-mono text-[13px] leading-relaxed text-sand/90">{children}</div>
    </details>
  );
}

/** A small honest label: what this does not prove, or what is mine. Always visible. */
export function Caveat({ children }: { children: ReactNode }) {
  return <p className="max-w-[70ch] border-l-2 border-rust pl-3 text-[13px] leading-snug text-dust">{children}</p>;
}

export function Num({ v, unit, className = "" }: { v: string; unit?: string; className?: string }) {
  return (
    <span className={`whitespace-nowrap ${className}`}>
      <span className="font-mono">{v}</span>
      {unit ? <span className="ml-1 font-text text-[0.75em] uppercase tracking-wider text-dust">{unit}</span> : null}
    </span>
  );
}

export function Loading({ what }: { what: string }) {
  return <p className="font-mono text-[13px] text-dust">reading {what} from Hedera…</p>;
}

export function Failed({ what, error }: { what: string; error: string }) {
  return <p className="font-mono text-[13px] text-vermilion">could not read {what}: {error}</p>;
}
