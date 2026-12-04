// The part every page shares: the front panel along the top (one channel per question the site answers, the current one lit),
// and the footer. Built with textContent only.
import { draw } from "./dots.js";

export const CHANNELS = [
  { href: "index.html", key: "coupon", label: "coupon", ask: "Will the box make its next coupon?" },
  { href: "box.html", key: "box", label: "box", ask: "Is it working right now?" },
  { href: "chip.html", key: "chip", label: "chip", ask: "Is this really one machine?" },
  { href: "auction.html", key: "auction", label: "auction", ask: "Who lends, and at what price?" },
  { href: "agents.html", key: "agents", label: "agents", ask: "Why did the agent bid that?" },
  { href: "mandates.html", key: "mandates", label: "mandates", ask: "Who sets the agent's limits?" },
  { href: "schedule.html", key: "schedule", label: "schedule", ask: "Who presses pay?" },
];

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function mountShell(current) {
  const nav = document.getElementById("panel");
  if (nav) {
    const brand = el("a", "panel-brand");
    brand.href = "index.html";
    const c = document.createElement("canvas");
    brand.append(c);
    const list = el("ol", "channels");
    CHANNELS.forEach((ch, i) => {
      const li = el("li", ch.key === current ? "on" : "");
      const a = el("a");
      a.href = ch.href;
      a.title = ch.ask;
      if (ch.key === current) a.setAttribute("aria-current", "page");
      a.append(el("span", "ch-led"), el("span", "ch-num", String(i + 1)), el("span", "ch-label", ch.label));
      li.append(a);
      list.append(li);
    });
    nav.replaceChildren(brand, list);
    draw(c, "BOX BOND", { rows: 7, cell: 3, dot: 2, on: "#cfd3cb", off: "#202523", label: "Box Bond" });
  }
  const ask = document.getElementById("ask");
  const ch = CHANNELS.find((x) => x.key === current);
  if (ask && ch) ask.textContent = ch.ask;
  const foot = document.getElementById("foot");
  if (foot) {
    const src = el("a", "", "Source, branch agentic-markets");
    src.href = "https://github.com/altf4-games/namegate/tree/agentic-markets";
    src.rel = "noopener";
    foot.replaceChildren(src, el("span", "", "Hedera testnet · Sepolia for ENS · all times IST"));
  }
}

/** A HashScan link for a transaction hash or a consensus-timestamped transaction id. */
export function txLink(hashOrId, text) {
  const a = el("a", "tx", text ?? `${String(hashOrId).slice(0, 10)}…`);
  a.href = `https://hashscan.io/testnet/transaction/${hashOrId}`;
  a.rel = "noopener";
  a.target = "_blank";
  return a;
}

export function addrLink(address, text) {
  const a = el("a", "tx", text ?? `${address.slice(0, 8)}…${address.slice(-4)}`);
  a.href = `https://hashscan.io/testnet/${address.startsWith("0.0.") ? "account" : "contract"}/${address}`;
  a.rel = "noopener";
  a.target = "_blank";
  return a;
}
