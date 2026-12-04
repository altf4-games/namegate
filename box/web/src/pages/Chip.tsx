import { Sign, LedRow } from "../ui/led";
import board from "../../../dashboard/img/board.png";
import { Ask, Say, Fold, Caveat, Tx, Addr, Loading, Failed } from "../ui/bits";
import { useLoad } from "../lib/useLoad";
import { CONFIG, DEMO_TRUST, readCertificate, readChipCalls, chainOf, istStamp } from "../lib/data";

const SHORT: Record<string, string> = { verifyEk: "GENUINE CHIP", challenge: "CHALLENGED", reveal: "SAME CHIP", revealSeed: "AUDITABLE", pledge: "PLEDGED ONCE" };
const PLAIN: Record<string, string> = {
  verifyEk: "certificate checked against Nuvoton's root key, in Solidity",
  challenge: "a challenger encrypts a secret to that chip, bound to one key",
  reveal: "only that chip, holding that key, could decrypt it",
  revealSeed: "anyone can rebuild the challenge byte for byte",
  pledge: "one pledge per chip, however many keys it makes",
};
const REFUSED: Record<string, string> = {
  BadCertSignature: "FAKE CERT", UntrustedRoot: "WRONG ROOT", BadCert: "BROKEN CERT", AlreadyPledged: "PLEDGED TWICE", BadPublicArea: "KEY COULD LEAVE",
  NameMismatch: "WRONG KEY", BadCommit: "WRONG SECRET", BadSignature: "NOT THE CHIP", NotBound: "SOFTWARE KEY", NotChallenger: "NOT THE CHALLENGER",
};

export function ChipPage() {
  const load = useLoad(async () => {
    const [cert, live, demo] = await Promise.all([readCertificate(fetch, CONFIG.mirror, CONFIG.trust), readChipCalls(fetch, CONFIG.mirror, CONFIG.trust), readChipCalls(fetch, CONFIG.mirror, DEMO_TRUST)]);
    return { cert: cert as any, live: chainOf(live) as any, demo: chainOf(demo) as any };
  });
  const d = load.data;
  if (!d) return load.error ? <Failed what="the trust contract" error={load.error} /> : <Loading what="the trust contract" />;
  const proven = d.live.steps.filter((s: any) => s.call).length;
  const groups = new Map<string, any[]>();
  for (const r of d.demo.refused) groups.set(r.reason?.name ?? "refused", [...(groups.get(r.reason?.name ?? "refused") ?? []), r]);
  const c = d.cert;
  return (
    <div className="flex flex-col gap-9">
      <section className="flex flex-col gap-3">
        <Ask>Is this really one machine?</Ask>
        <Sign text={`${proven} OF ${d.live.steps.length} PROVEN`} tone={proven === d.live.steps.length ? "saffron" : "sand"} className="h-[15vh] min-h-[80px]" />
        <Say>The box's chip proved on chain that it is a genuine Nuvoton TPM, that the key signing its receipts lives inside it, and that it is pledged to this bond and no other.</Say>
      </section>

      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section className="border border-umber bg-soot p-5">
        <span className="text-[12px] uppercase tracking-[0.14em] text-dust">the certificate the box sent, decoded in your browser from the transaction's bytes</span>
        <Sign text={(c.issuer.CN ?? "unknown issuer").toUpperCase()} tone="sand" className="mt-3 h-[7vh] min-h-[40px]" />
        <p className="mt-3 font-mono text-[14px] text-sand">{c.keyAlg}-{c.keyBits} endorsement key · valid {c.notBefore} to {c.notAfter} · SHA-256 <span className="text-saffron">{c.sha256.slice(0, 12)}…{c.sha256.slice(-8)}</span></p>
        <p className="mt-1 font-mono text-[12.5px] text-dust">{c.bytes} bytes · {c.signatureAlg} checked on chain for {c.gasUsed?.toLocaleString("en-US")} gas · {istStamp(c.atS)} · <Tx hash={c.tx} /></p>
      </section>
      <figure className="flex flex-col gap-2">
        <img src={board} alt="Inside the box: the OptiPlex board, rendered as LED dots" className="w-full" />
        <figcaption className="text-[12px] text-dust">Inside the box. The chip is on this board; this photo does not single it out.</figcaption>
      </figure>
      </div>

      <section className="relative">
        <LedRow className="absolute left-0 right-0 top-[44px] h-[7px]" />
        <ol className="relative grid grid-cols-2 gap-6 md:grid-cols-5">
          {d.live.steps.map((s: any, i: number) => (
            <li key={s.fn} className="flex min-w-0 flex-col items-start gap-2">
              <span className={`grid h-[22px] w-[22px] place-items-center font-mono text-[12px] ${s.call ? "bg-saffron text-night" : "border border-dashed border-rust text-dust"}`}>{i + 1}</span>
              <div className="w-full bg-night pr-2"><Sign text={SHORT[s.fn]} bare={!s.call} className="h-[40px]" /></div>
              <p className="text-[13px] leading-snug text-sand">{PLAIN[s.fn]}</p>
              {s.call ? <p className="font-mono text-[12px] text-dust">{Number(s.call.gasUsed).toLocaleString("en-US")} gas · <Tx hash={s.call.hash} /></p> : <p className="font-mono text-[12px] text-dust">not on chain yet</p>}
            </li>
          ))}
        </ol>
      </section>

      <section className="flex flex-col gap-4">
        <span className="text-[12px] uppercase tracking-[0.14em] text-dust">attacks the contract refused, as real reverted transactions</span>
        <div className="flex flex-wrap gap-x-10 gap-y-6">
          {[...groups.entries()].map(([name, xs]) => (
            <div key={name} className="flex flex-col gap-1">
              <Sign text={REFUSED[name] ?? name.toUpperCase()} tone="vermilion" className="h-[46px]" />
              <span className="max-w-[34ch] text-[13px] leading-snug text-dust">{xs[0].words}</span>
              <span className="font-mono text-[12px]">{xs.length > 1 ? `${xs.length}× · ` : ""}{xs.slice(0, 3).map((x: any, k: number) => <span key={x.hash}>{k ? " " : ""}<Tx hash={x.hash}>{`tx${xs.length > 1 ? k + 1 : ""} ↗`}</Tx></span>)}</span>
            </div>
          ))}
        </div>
      </section>

      <Caveat>The chip proves which chip signed the receipts. It does not prove the buyers are real, which software ran (that needs a PCR quote), or that the chip sits in this OptiPlex rather than another Nuvoton machine.</Caveat>

      <Fold title="Full certificate fields and contracts">
        <p>issuer {c.issuer.O}, {c.issuer.C} · serial {c.serial} · subject empty, as on every TPM endorsement certificate</p>
        <p>fingerprint {c.sha256}</p>
        <p>live trust contract <Addr id={CONFIG.trust} /> · contract I used for the attack attempts, same chip <Addr id={DEMO_TRUST} /></p>
        <p>{d.live.batches} receipt batches signed by the bound key and checked on chain</p>
      </Fold>
    </div>
  );
}
