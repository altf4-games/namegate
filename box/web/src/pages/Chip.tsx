import { Sign, LedRow } from "../ui/led";
import board from "../../../dashboard/img/board.png";
import { Ask, Say, Caveat, Tx, Loading, Failed } from "../ui/bits";
import { Page, Paper, PLine, PRule, PH, PFaint, PStamp, PLink } from "../ui/paper";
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
  const stage = (
    <>
      <section className="flex flex-col gap-3">
        <Ask>Is this really one machine?</Ask>
        <Sign text={`${proven} OF ${d.live.steps.length} PROVEN`} tone={proven === d.live.steps.length ? "saffron" : "sand"} className="h-[13vh] min-h-[60px]" />
        <Say>The box's chip proved on chain that it is a genuine Nuvoton TPM, that the key signing its receipts lives inside it, and that it is pledged to this bond and no other.</Say>
      </section>

      <div className="grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_220px]">
        <section className="border border-umber bg-soot p-4">
          <span className="text-[11px] uppercase tracking-[0.14em] text-dust">certificate decoded in your browser from the transaction's bytes</span>
          <Sign text={(c.issuer.CN ?? "unknown issuer").toUpperCase()} tone="amber" rows={9} className="mt-3 h-[40px]" />
          <p className="mt-3 text-[13px] text-sand">{c.keyAlg}-{c.keyBits} endorsement key · valid {c.notBefore} to {c.notAfter}</p>
          <p className="text-[13px] text-saffron">SHA-256 {c.sha256.slice(0, 16)}…{c.sha256.slice(-8)}</p>
        </section>
        <figure className="flex flex-col gap-2">
          <img src={board} alt="Inside the box: the OptiPlex board, rendered as LED dots" className="w-full" />
          <figcaption className="text-[12px] text-dust">The chip is on this board; this photo does not single it out.</figcaption>
        </figure>
      </div>

      <section className="relative">
        <LedRow tone="rust" className="absolute left-0 right-0 top-[10px] hidden h-[5px] md:block" />
        <ol className="relative grid grid-cols-1 gap-5 sm:grid-cols-2 md:grid-cols-5 md:gap-4">
          {d.live.steps.map((s: any, i: number) => (
            <li key={s.fn} className="flex min-w-0 flex-col items-start gap-2">
              <span className={`grid h-[24px] w-[24px] place-items-center text-[12px] font-bold ${s.call ? "bg-saffron text-night" : "border border-dashed border-rust text-dust"}`}>{i + 1}</span>
              <div className="w-full"><Sign text={SHORT[s.fn]} bare={!s.call} rows={7} className="h-[26px]" /></div>
              <p className="text-[13px] leading-snug text-sand">{PLAIN[s.fn]}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="flex flex-col gap-4">
        <span className="text-[12px] uppercase tracking-[0.14em] text-dust">attacks the contract refused, as real reverted transactions</span>
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {[...groups.entries()].map(([name, xs]) => (
            <div key={name} className="flex min-w-0 flex-col gap-1">
              <div className="w-full"><Sign text={REFUSED[name] ?? name.toUpperCase()} tone="vermilion" rows={7} className="h-[26px]" /></div>
              <span className="text-[12px] leading-snug text-dust">{xs[0].words}</span>
              <span className="text-[12px]">{xs.length > 1 ? `${xs.length}× · ` : ""}{xs.slice(0, 3).map((x: any, k: number) => <span key={x.hash}>{k ? " " : ""}<Tx hash={x.hash}>{`tx${xs.length > 1 ? k + 1 : ""} ↗`}</Tx></span>)}</span>
            </div>
          ))}
        </div>
      </section>

      <Caveat>The chip proves which chip signed the receipts. It does not prove the buyers are real, which software ran (that needs a PCR quote), or that the chip sits in this OptiPlex rather than another Nuvoton machine.</Caveat>
    </>
  );
  const paper = (
    <Paper slot={`${proven} of ${d.live.steps.length} steps proven on chain`} led={proven === d.live.steps.length ? "green" : "amber"} title="Trust receipt" sub={<>trust contract <PLink addr={CONFIG.trust}>{CONFIG.trust.slice(0, 10)}…</PLink></>}>
      <PRule />
      <PH>The certificate</PH>
      <PLine k="issuer" v={c.issuer.CN} />
      <PLine k="organisation" v={`${c.issuer.O ?? ""}, ${c.issuer.C ?? ""}`} />
      <PLine k="subject" v="empty (as on every EK cert)" />
      <PLine k="key" v={`${c.keyAlg}-${c.keyBits}`} />
      <PLine k="valid" v={`${c.notBefore} to ${c.notAfter}`} />
      <PLine k="serial" v={String(c.serial).slice(0, 18)} />
      <PLine k="size" v={`${c.bytes} bytes`} />
      <PLine k="signature" v={c.signatureAlg} />
      <p className="break-all">sha-256 {c.sha256}</p>
      <PRule />
      <PH>The steps, on chain</PH>
      {d.live.steps.map((s: any, i: number) => (
        <PLine key={s.fn} k={<>{i + 1}. {SHORT[s.fn].toLowerCase()} {s.call ? <PLink tx={s.call.hash} /> : null}</>} v={s.call ? `${Number(s.call.gasUsed).toLocaleString("en-US")} gas` : <PStamp>NOT YET</PStamp>} />
      ))}
      <PLine k="receipt batches checked since" v={String(d.live.batches)} />
      <PRule />
      <PH>Refused</PH>
      {d.demo.refused.slice(0, 10).map((r: any) => <PLine key={r.hash} k={<>{(REFUSED[r.reason?.name] ?? r.reason?.name ?? "refused").toLowerCase()} <PLink tx={r.hash} /></>} v={istStamp(r.atS).replace(" IST", "")} />)}
      <PFaint>Attack attempts ran on a second trust contract holding the same chip, <PLink addr={DEMO_TRUST}>{DEMO_TRUST.slice(0, 10)}…</PLink>, so the live bond's record stays clean.</PFaint>
    </Paper>
  );
  return <Page stage={stage} paper={paper} />;
}
