// Says whether the box is online, from the HCS ledger topic on the mirror node (not from the box).
// Env: BOX_HCS_TOPIC (default: the project topic), MIRROR_NODE (default: testnet mirror).
// Run: npm run box:presence

import { outagesFrom, presenceFrom, topicTimestamps } from "../src/presence.js";

const ist = (s: number) => new Date(s * 1000).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour12: false }) + " IST";

async function main() {
  const mirror = process.env.MIRROR_NODE ?? "https://testnet.mirrornode.hedera.com";
  const topic = process.env.BOX_HCS_TOPIC ?? "0.0.11724077";
  const now = Math.floor(Date.now() / 1000);
  const ts = await topicTimestamps(mirror, topic, 100);
  const p = presenceFrom(ts, now);
  if (p.status === "never-seen") console.log(`topic ${topic}: no messages yet`);
  else if (p.status === "online") console.log(`ONLINE: last heard ${ist(p.lastSeen)} (${p.silentForS} s ago)`);
  else console.log(`OFFLINE since ${ist(p.offlineSince)} (silent ${p.silentForS} s)`);
  const outages = outagesFrom(ts);
  console.log(`${ts.length} newest messages read; ${outages.length} silent gap(s) longer than the limit:`);
  for (const o of outages) console.log(`  silent from ${ist(o.from)} to ${ist(o.to)} (${o.to - o.from} s)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
