// The accounts that keep the bond running, read from the mirror node, each against the floor below which it stops
// doing its job. Floors are my parameters, set from measured costs (see FLOOR_NOTES), not network facts.

export const USDC = "0.0.429274";

/** A tinybar floor per job. The box submits signed batches (a 900,000-gas call holds about 1.6 HBAR). The fee vault
 * pays each scheduled tick (the scheduler wants about 3.3 HBAR on hand at a 2M gas limit, and a rescheduling tick
 * costs about 2.7). A lender pays gas on its bid (about 1.6 HBAR held) and its HCS posts, and pays for its model calls
 * in USDC (2,000 units a call). */
export const FLOORS = {
  box: { hbar: 300_000_000n },
  vault: { hbar: 600_000_000n },
  lender: { hbar: 200_000_000n, usdc: 20_000n },
};

export const FLOOR_NOTES = {
  box: "submits the chip-signed batches; below 3 HBAR a batch can fail on its gas hold",
  vault: "pays the scheduler for each coupon tick; below 6 HBAR the next tick may not run",
  lender: "pays gas on its bids and HCS posts in HBAR, and its model calls in USDC",
};

/** "low" below the floor, "ok" at or above it, "unknown" when the balance could not be read. */
export function fundStatus(balance, floor) {
  if (balance === null || balance === undefined) return "unknown";
  return balance < floor ? "low" : "ok";
}

/** One account's HBAR (and USDC when a USDC floor is set) against its floors. A mirror error is "unknown", never "ok". */
export async function readFund(fetchFn, mirror, { name, account, role }) {
  const floor = FLOORS[role];
  if (!floor) throw new Error(`no floor for role ${role}`);
  let hbar = null;
  let usdc = null;
  try {
    const r = await fetchFn(`${mirror}/api/v1/accounts/${account}`);
    if (r.ok) {
      const j = await r.json();
      const b = j?.balance;
      if (b && b.balance !== undefined && b.balance !== null) hbar = BigInt(b.balance);
      if (floor.usdc !== undefined && Array.isArray(b?.tokens)) {
        const t = b.tokens.find((x) => x.token_id === USDC);
        usdc = t ? BigInt(t.balance) : 0n;
      }
    }
  } catch {
    hbar = null;
    usdc = null;
  }
  const hbarStatus = fundStatus(hbar, floor.hbar);
  const usdcStatus = floor.usdc === undefined ? null : fundStatus(usdc, floor.usdc);
  const statuses = [hbarStatus, usdcStatus].filter((s) => s !== null);
  const status = statuses.includes("low") ? "low" : statuses.includes("unknown") ? "unknown" : "ok";
  return { name, account, role, hbar, usdc, hbarFloor: floor.hbar, usdcFloor: floor.usdc ?? null, status, note: FLOOR_NOTES[role] };
}

export async function readFunds(fetchFn, mirror, accounts) {
  return Promise.all(accounts.map((a) => readFund(fetchFn, mirror, a)));
}

/** The lines a person should act on: every account that is low or could not be read. */
export function fundWarnings(rows) {
  return rows
    .filter((r) => r.status !== "ok")
    .map((r) => (r.status === "unknown" ? `${r.name} (${r.account}): balance could not be read` : `${r.name} (${r.account}) is low: ${r.note}`));
}
