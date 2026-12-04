/**
 * Prices a request in US cents and converts to tinybar with Hedera's exchange-rate system contract (0x168,
 * `tinycentsToTinybars`), instead of a fixed HBAR amount that drifts from what the work costs.
 *
 * The rate is cached: a buyer's 402 and the paid retry are two requests, and a price that changed between them would
 * make the payment fail verification, so the quote is held for `ttlMs` (default 10 minutes; the network rate itself moves
 * about hourly). If the contract cannot be read, the last good quote is used for up to `maxStaleMs`; beyond that, or if it
 * was never read, the FIXED fallback price is used and said so in the log. A stand-in kept only so the box keeps selling.
 */
export interface RateSource {
  tinycentsToTinybars(tinycents: bigint): Promise<bigint>;
}

export interface PricerOptions {
  /** Price per request in tinycents (1 US cent = 100,000,000 tinycents). */
  tinycents: bigint;
  source: RateSource;
  /** Used only when no recent rate is available. */
  fallbackTinybar: bigint;
  ttlMs?: number;
  maxStaleMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

export interface Quote {
  tinybar: bigint;
  basis: "exchange-rate" | "fixed-fallback";
  /** When the rate was read (ms), for exchange-rate quotes. */
  at?: number;
}

export function createPricer(o: PricerOptions): { quote(): Promise<Quote> } {
  const ttl = o.ttlMs ?? 10 * 60_000;
  const maxStale = o.maxStaleMs ?? 60 * 60_000;
  const now = o.now ?? Date.now;
  const log = o.log ?? (() => {});
  let last: { tinybar: bigint; at: number } | undefined;
  let inflight: Promise<void> | undefined;

  const refresh = async () => {
    try {
      const tinybar = await o.source.tinycentsToTinybars(o.tinycents);
      if (tinybar <= 0n) throw new Error(`exchange rate gave ${tinybar} tinybar`);
      last = { tinybar, at: now() };
    } catch (e) {
      log(`exchange-rate read failed: ${(e as Error).message}`);
    }
  };

  return {
    async quote() {
      if (!last || now() - last.at >= ttl) {
        inflight ??= refresh().finally(() => {
          inflight = undefined;
        });
        await inflight;
      }
      if (last && now() - last.at < maxStale) return { tinybar: last.tinybar, basis: "exchange-rate", at: last.at };
      log(`no exchange rate newer than ${maxStale / 60_000} minutes: using the fixed fallback price ${o.fallbackTinybar} tinybar`);
      return { tinybar: o.fallbackTinybar, basis: "fixed-fallback" };
    },
  };
}
