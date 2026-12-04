/**
 * The "keep it solvent" price. The servicer's reserve must reach `target` (the coupon due plus any arrears) before the
 * next coupon. When it is short, the box sells compute cheaper so that more people have a reason to pay it, and the cheaper
 * the closer the coupon is. A public rule, not a model decision:
 *
 *   discount = MAX_DISCOUNT x (share of the target still missing) x (how close the coupon is, 0 a full period away, 1 due)
 *
 * rounded DOWN to a multiple of STEP_BPS. The steps are coarse and the state is sampled once a minute (see the caller)
 * because a buyer's 402 quote and its paid retry are two requests, and a price that moved in between fails verification.
 * Nothing is discounted when the reserve already covers the target, or when no coupon chain is running (nothing to save).
 */
export const BPS = 10_000n;
export const MAX_DISCOUNT_BPS = 7_000n;
export const STEP_BPS = 1_000n;

export interface SolvencyState {
  running: boolean;
  reserve: bigint;
  target: bigint;
  /** Unix seconds of the next scheduled coupon. */
  nextCouponAt: bigint;
  /** The coupon period in seconds. */
  period: bigint;
  nowS: bigint;
}

export interface Rescue {
  discountBps: bigint;
  /** Tinybar the reserve still lacks for the next coupon (0 when covered). */
  shortfall: bigint;
  /** Seconds until the next coupon (negative when overdue). */
  secondsLeft: bigint;
  why: "no coupon chain running" | "reserve covers the next coupon" | "reserve short";
}

export function rescueDiscount(s: SolvencyState): Rescue {
  const secondsLeft = s.nextCouponAt - s.nowS;
  if (!s.running || s.period <= 0n) return { discountBps: 0n, shortfall: 0n, secondsLeft, why: "no coupon chain running" };
  const shortfall = s.target > s.reserve ? s.target - s.reserve : 0n;
  if (shortfall === 0n) return { discountBps: 0n, shortfall: 0n, secondsLeft, why: "reserve covers the next coupon" };
  const left = secondsLeft < 0n ? 0n : secondsLeft > s.period ? s.period : secondsLeft;
  const urgencyBps = ((s.period - left) * BPS) / s.period; // 0 a period away, 10,000 when due
  const missingBps = (shortfall * BPS) / s.target;
  const raw = (MAX_DISCOUNT_BPS * missingBps * urgencyBps) / (BPS * BPS);
  return { discountBps: (raw / STEP_BPS) * STEP_BPS, shortfall, secondsLeft, why: "reserve short" };
}

export const discounted = (priceTinybar: bigint, discountBps: bigint): bigint => (priceTinybar * (BPS - discountBps)) / BPS;

/** Reads the state at most once per `bucketS` seconds, aligned to the clock, so every quote inside a bucket agrees. */
export function sampledState(read: () => Promise<Omit<SolvencyState, "nowS">>, o: { bucketS?: number; nowMs?: () => number; log?: (l: string) => void } = {}) {
  const bucketS = BigInt(o.bucketS ?? 60);
  const nowMs = o.nowMs ?? Date.now;
  const log = o.log ?? (() => {});
  let held: { bucket: bigint; state: SolvencyState } | undefined;
  let inflight: Promise<void> | undefined;
  return async (): Promise<SolvencyState | undefined> => {
    const nowS = BigInt(Math.floor(nowMs() / 1000));
    const bucket = nowS / bucketS;
    if (!held || held.bucket !== bucket) {
      inflight ??= read()
        .then((s) => {
          held = { bucket, state: { ...s, nowS: bucket * bucketS } };
        })
        .catch((e) => log(`solvency state read failed: ${(e as Error).message}`))
        .finally(() => {
          inflight = undefined;
        });
      await inflight;
    }
    return held?.state;
  };
}
