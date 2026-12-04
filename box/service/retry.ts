/** Runs `fn` until it succeeds, waiting `delayMs` between tries; throws the last error after `attempts` failures.
 * The box starts at power-up before its network does, so a start-up step that needs the network must not give up on the first failure. */
export async function retry<T>(fn: () => Promise<T>, o: { attempts: number; delayMs: number; sleep?: (ms: number) => Promise<void>; onFail?: (e: Error, n: number) => void }): Promise<T> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let last: Error = new Error("no attempt made");
  for (let n = 1; n <= o.attempts; n++) {
    try {
      return await fn();
    } catch (e) {
      last = e instanceof Error ? e : new Error(String(e));
      o.onFail?.(last, n);
      if (n < o.attempts) await sleep(o.delayMs);
    }
  }
  throw last;
}
