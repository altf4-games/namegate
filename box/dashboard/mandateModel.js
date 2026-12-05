// The mandates as the humans wrote them on ENS (Sepolia) and as the hook enforces them on Hedera, and every bid the hook refused
// for breaking one, across all the auctions. No DOM here.
import { readMandate, readAttempts, AUCTION } from "./auctionModel.js";

export const ENS = {
  rpc: "https://ethereum-sepolia-rpc.publicnode.com",
  resolver: "0x980ea45e726bfdcb3ca242d767e7ba0acd817251",
  // namehash of each name, computed when this file was written (the page has no keccak); a test recomputes them.
  nodes: { "lendera.namegate.eth": "0x13e86a88ca19e755c4da6065ee92ed509228952017313207fa6d65f0b9bdba2d", "lenderb.namegate.eth": "0xff1966d3b4234bb6a4091181e025f825f8add1ab71fb1d41febb26157345f447" },
};
export const PAST_AUCTIONS = [
  "0x5107D498C1e33Df47668982f3573058C7083C8D2", "0x9F6aA9d3173ea355B85A87Db1367C7E524686527", "0x6Ca8404D9E8FcCF68F4FE30974D2b5493B26b38e",
  "0x32dF8dC0cb281BF9619C7bB0Fd1aF36529401D97", "0xD3DB6FBE9840b5770e3e359d23BAE50204b3BD3c", "0x901F4748815Dd5ea1EFa824B31a2Ba4E5C65a212", AUCTION.auction,
];
const TEXT = "0x59d1d43c"; // text(bytes32,string)

/** ABI-encoded text(node, key). */
export function textCall(node, key) {
  const bytes = new TextEncoder().encode(key);
  const hexKey = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return TEXT + node.replace(/^0x/, "") + (0x40).toString(16).padStart(64, "0") + bytes.length.toString(16).padStart(64, "0") + hexKey.padEnd(Math.ceil(hexKey.length / 64) * 64 || 64, "0");
}

export function decodeString(result) {
  const h = String(result).replace(/^0x/, "");
  if (h.length < 128) return "";
  const len = parseInt(h.slice(64, 128), 16);
  return new TextDecoder().decode(Uint8Array.from(h.slice(128, 128 + len * 2).match(/../g) ?? [], (b) => parseInt(b, 16)));
}

export async function ensText(fetchFn, name, key, ens = ENS) {
  const r = await fetchFn(ens.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: ens.resolver, data: textCall(ens.nodes[name], key) }, "latest"] }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return decodeString(j.result);
}

/** For each agent: what its human wrote on ENS and what the Hedera mirror holds now. */
export async function readMandates(fetchFn) {
  return Promise.all(AUCTION.bidders.filter((b) => b.ens).map(async (b) => {
    const [price, exposure, mirror] = await Promise.all([ensText(fetchFn, b.ens, "mandate.max-price"), ensText(fetchFn, b.ens, "mandate.max-exposure"), readMandate(fetchFn, b.evm)]);
    return { ...b, ensName: b.ens, ens: { maxPrice: price, maxExposure: exposure }, mirror, inSync: price === String(mirror.maxPricePerToken) && exposure === String(mirror.maxExposure) };
  }));
}

/** Every bid any hook refused for breaking a mandate, across every auction, newest first. */
export async function readMandateRefusals(fetchFn) {
  const lists = await Promise.all(PAST_AUCTIONS.map((a) => readAttempts(fetchFn, { ...AUCTION, auction: a }, 2).then((xs) => xs.map((x) => ({ ...x, auction: a })))));
  return lists.flat().filter((x) => !x.ok && x.reason?.viaHook && /Mandate/.test(x.reason.name)).sort((p, q) => q.atS - p.atS);
}
