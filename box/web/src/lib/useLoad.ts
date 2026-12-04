import { useEffect, useRef, useState } from "react";

/** Runs a reader now and every `everyMs`; keeps the last good value while a refresh is in flight or fails. */
export function useLoad<T>(read: () => Promise<T>, everyMs = 0): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    let live = true;
    const run = () =>
      readRef.current().then(
        (d) => { if (live) { setData(d); setError(null); } },
        (e: unknown) => { if (live) setError(e instanceof Error ? e.message : String(e)); },
      );
    run();
    const t = everyMs > 0 ? setInterval(run, everyMs) : null;
    return () => { live = false; if (t) clearInterval(t); };
  }, [everyMs]);
  return { data, error };
}

/** Seconds since the epoch, ticking once a second. */
export function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}
