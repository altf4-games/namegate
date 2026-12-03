/**
 * Hashio refuses a transaction whose gas price is under its current minimum, and the minimum moves between viem's
 * estimate and the send (seen on testnet: estimate 1.69e12, minimum 1.77e12). The refusal is immediate and nothing
 * was sent, so asking again with a fresh estimate is safe.
 */
export function isGasPriceTooLow(e: unknown): boolean {
  const text = [(e as { message?: string })?.message, (e as { details?: string })?.details, (e as { shortMessage?: string })?.shortMessage]
    .filter((x): x is string => typeof x === "string")
    .join(" ");
  return /below configured minimum gas price/i.test(text);
}

export async function withGasPriceRetry<T>(send: () => Promise<T>, opts: { attempts?: number; delayMs?: number } = {}): Promise<T> {
  const attempts = opts.attempts ?? 4;
  const delayMs = opts.delayMs ?? 2000;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await send();
    } catch (e) {
      if (!isGasPriceTooLow(e)) throw e;
      last = e;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw last;
}
