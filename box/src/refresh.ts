// Which compliance records need republishing. The Hedera compliance mirror treats a record older than `maxStaleness` (24 h)
// as no record, so every agent, the seller and each auction has to be republished at least daily. Publishing is permissionless
// and takes about 19 minutes to arrive, so a record that was just republished must not be republished again while its message is
// still in flight.

export interface Entry {
  label: string;
  /** Seconds since the mirror last recorded this account's compliance, or null if it never has. */
  staleS: number | null;
  authorized: boolean;
  /** When this label was last sent, unix seconds, from the job's own state (null if never). */
  lastSentS: number | null;
}

export const MAX_STALENESS_S = 86_400;
/** Republish when a record is this old: leaves hours of slack for a failed run. */
export const REFRESH_AFTER_S = 16 * 3_600;
/** The cross-chain message takes about 19 minutes (1,153 to 1,157 s measured); do not send again within this window. */
export const IN_FLIGHT_S = 45 * 60;

export function dueLabels(entries: Entry[], nowS: number): string[] {
  return entries
    .filter((e) => {
      if (e.lastSentS !== null && nowS - e.lastSentS < IN_FLIGHT_S) return false;
      if (e.staleS === null) return true;
      return !e.authorized || e.staleS >= REFRESH_AFTER_S;
    })
    .map((e) => e.label);
}
