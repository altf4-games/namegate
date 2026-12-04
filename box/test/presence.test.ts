import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { outagesFrom, presenceFrom, readPresence, secondsOf, topicTimestamps } from "../src/presence.js";

const T = 1_796_000_000;

test("no messages means never seen, not online and not offline", () => {
  assert.deepEqual(presenceFrom([], T), { status: "never-seen" });
});

test("a box heard from within two intervals is online; the limit itself is still online, one second past it is offline", () => {
  assert.equal(presenceFrom([T], T + 10).status, "online");
  assert.equal(presenceFrom([T], T + 600).status, "online");
  const p = presenceFrom([T], T + 601);
  assert.deepEqual(p, { status: "offline", lastSeen: T, offlineSince: T, silentForS: 601 });
});

test("the newest message decides, whatever the order", () => {
  const p = presenceFrom([T + 100, T + 700, T + 400], T + 750);
  assert.deepEqual(p, { status: "online", lastSeen: T + 700, silentForS: 50 });
});

test("the interval is a parameter", () => {
  assert.equal(presenceFrom([T], T + 601, 600).status, "online");
  assert.equal(presenceFrom([T], T + 1201, 600).status, "offline");
});

test("outages are gaps longer than the limit between consecutive messages, in order", () => {
  const ts = [T + 1500, T, T + 300, T + 600, T + 1200 - 1, T + 1800];
  // sorted: 0, 300, 600, 1199, 1500, 1800 → no gap > 600
  assert.deepEqual(outagesFrom(ts), []);
  const gap = [T, T + 300, T + 901, T + 1201, T + 3000];
  assert.deepEqual(outagesFrom(gap), [{ from: T + 300, to: T + 901 }, { from: T + 1201, to: T + 3000 }]);
  assert.deepEqual(outagesFrom([T, T + 601]), [{ from: T, to: T + 601 }]);
  assert.deepEqual(outagesFrom([T, T + 600]), []);
  assert.deepEqual(outagesFrom([T]), []);
});

test("consensus timestamps are read as whole seconds; garbage is refused", () => {
  assert.equal(secondsOf("1796367850.603274367"), 1796367850);
  assert.throws(() => secondsOf("abc"), /unreadable/);
  assert.throws(() => secondsOf("0.5"), /unreadable/);
});

async function mirror(status: number, body: unknown) {
  let url = "";
  const s = createServer((req, res) => {
    url = req.url ?? "";
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  return { origin: `http://127.0.0.1:${(s.address() as { port: number }).port}`, url: () => url, close: () => s.close() };
}

test("the mirror node is asked for the newest messages of the topic, and the result is read as seconds", async () => {
  const m = await mirror(200, { messages: [{ consensus_timestamp: `${T + 5}.1` }, { consensus_timestamp: `${T}.9` }] });
  const ts = await topicTimestamps(m.origin, "0.0.7", 2);
  m.close();
  assert.deepEqual(ts, [T + 5, T]);
  assert.equal(m.url(), "/api/v1/topics/0.0.7/messages?order=desc&limit=2");
});

test("an HTTP error from the mirror node is an error, never a status", async () => {
  const m = await mirror(503, {});
  await assert.rejects(readPresence(m.origin, "0.0.7", T), /mirror node 503/);
  m.close();
});

test("an empty topic reads as never seen; a stale newest message reads as offline since that message", async () => {
  const empty = await mirror(200, { messages: [] });
  assert.deepEqual(await readPresence(empty.origin, "0.0.7", T), { status: "never-seen" });
  empty.close();
  const stale = await mirror(200, { messages: [{ consensus_timestamp: `${T - 5000}.0` }] });
  const p = await readPresence(stale.origin, "0.0.7", T);
  stale.close();
  assert.deepEqual(p, { status: "offline", lastSeen: T - 5000, offlineSince: T - 5000, silentForS: 5000 });
});

test("readPresence asks for one message only", async () => {
  const m = await mirror(200, { messages: [] });
  await readPresence(m.origin, "0.0.7", T);
  m.close();
  assert.match(m.url(), /limit=1$/);
});
