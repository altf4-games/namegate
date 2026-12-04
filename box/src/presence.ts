/**
 * Whether the box is alive, read from the HCS ledger topic instead of from the box.
 *
 * A box that is down cannot report that it is down, so a dashboard cannot ask it. The service posts a heartbeat to the topic
 * every `HEARTBEAT_INTERVAL_S` and only the box's treasury key can submit to that topic, so the newest message's CONSENSUS
 * timestamp (set by Hedera, not by the box's clock) says when it was last heard from. Any message counts: a revenue or batch
 * message is as much a sign of life as a heartbeat.
 *
 * "Offline since" is the time of the last message heard. The box is called offline once it has been silent for more than
 * two heartbeat intervals (one late or lost beat does not flip it). Both numbers are parameters, not facts about the network.
 */
export const HEARTBEAT_INTERVAL_S = 300;
export const MISSED_BEATS_BEFORE_OFFLINE = 2;

export type Presence =
  | { status: "never-seen" }
  | { status: "online"; lastSeen: number; silentForS: number }
  | { status: "offline"; lastSeen: number; offlineSince: number; silentForS: number };

export interface Outage {
  /** Last message heard before the silence (seconds). */
  from: number;
  /** First message heard after it (seconds). */
  to: number;
}

const limitS = (intervalS: number) => intervalS * MISSED_BEATS_BEFORE_OFFLINE;

/** `consensusS`: consensus timestamps of messages on the topic, in seconds, any order. */
export function presenceFrom(consensusS: number[], nowS: number, intervalS = HEARTBEAT_INTERVAL_S): Presence {
  if (consensusS.length === 0) return { status: "never-seen" };
  const lastSeen = Math.max(...consensusS);
  const silentForS = nowS - lastSeen;
  if (silentForS > limitS(intervalS)) return { status: "offline", lastSeen, offlineSince: lastSeen, silentForS };
  return { status: "online", lastSeen, silentForS };
}

/** Gaps between consecutive messages longer than the offline limit: the box was silent, then came back. */
export function outagesFrom(consensusS: number[], intervalS = HEARTBEAT_INTERVAL_S): Outage[] {
  const sorted = [...consensusS].sort((a, b) => a - b);
  const out: Outage[] = [];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - sorted[i - 1] > limitS(intervalS)) out.push({ from: sorted[i - 1], to: sorted[i] });
  }
  return out;
}

/** Mirror-node consensus timestamps look like "1796367850.603274367"; the whole seconds are what matters here. */
export function secondsOf(consensusTimestamp: string): number {
  const s = Number(consensusTimestamp.split(".")[0]);
  if (!Number.isInteger(s) || s <= 0) throw new Error(`unreadable consensus timestamp: ${consensusTimestamp}`);
  return s;
}

/** Newest `limit` message timestamps of a topic, from the mirror node. Throws on any HTTP error: unknown is not "online". */
export async function topicTimestamps(mirrorOrigin: string, topicId: string, limit = 100): Promise<number[]> {
  const r = await fetch(`${mirrorOrigin.replace(/\/$/, "")}/api/v1/topics/${topicId}/messages?order=desc&limit=${limit}`);
  if (!r.ok) throw new Error(`mirror node ${r.status} for topic ${topicId}`);
  const j = (await r.json()) as { messages?: Array<{ consensus_timestamp: string }> };
  return (j.messages ?? []).map((m) => secondsOf(m.consensus_timestamp));
}

export async function readPresence(mirrorOrigin: string, topicId: string, nowS = Math.floor(Date.now() / 1000)): Promise<Presence> {
  return presenceFrom(await topicTimestamps(mirrorOrigin, topicId, 1), nowS);
}
