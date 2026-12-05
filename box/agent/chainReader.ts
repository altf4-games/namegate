import { decodeEventLog, namehash, parseAbi, type Hex, type PublicClient } from "viem";
import type { ChainReader } from "./facts.js";
import { chipFacts, couponHistory, type EarlierBond } from "./chip.js";
import { hederaRateSource } from "../service/rateHedera.js";

const servicerAbi = parseAbi([
  "function trust() view returns (address)",
  "function ekHash() view returns (bytes32)",
  "function issuer() view returns (address)",
  "function operator() view returns (address)",
  "function vault() view returns (address)",
  "function distributor() view returns (address)",
  "function period() view returns (uint256)",
  "function couponCount() view returns (uint256)",
  "function couponDue() view returns (uint256)",
  "function reserve() view returns (uint256)",
  "function operatorOwed() view returns (uint256)",
  "function arrears() view returns (uint256)",
  "function sweep() view returns (bool)",
  "function running() view returns (bool)",
  "function couponsDone() view returns (uint256)",
  "function nextCouponAt() view returns (uint256)",
  "function totalCredited() view returns (uint256)",
  "function totalToOperator() view returns (uint256)",
  "function totalToDistributor() view returns (uint256)",
  "function target() view returns (uint256)",
  "event BatchSettled(uint256 indexed nonce, bytes32 root, uint256 attested, uint256 credited, uint256 toReserve, uint256 toOperator)",
  "event CouponPaid(uint256 indexed index, uint256 due, uint256 paid, uint256 shortfall)",
]);
const trustAbi = parseAbi([
  "function predecessor() view returns (address)",
  "function pledgedTo(bytes32 ekHash) view returns (address)",
  "event EkVerified(bytes32 indexed ekHash, bytes modulus)",
  "event Challenged(uint256 indexed id, bytes32 indexed ekHash, bytes32 nameHash, bytes32 commit, address challenger, bytes credential)",
  "event Bound(uint256 indexed id, bytes32 indexed ekHash, bytes32 nameHash, bytes secret, bytes publicArea)",
  "event SeedRevealed(uint256 indexed id, bytes seed)",
  "event Pledged(bytes32 indexed ekHash, address indexed bond)",
]);
const bondAbi = parseAbi([
  "function name() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function getBondDetails() view returns ((bytes3 currency, uint256 nominalValue, uint8 nominalValueDecimals, uint256 startingDate, uint256 maturityDate))",
]);
const auctionAbi = parseAbi([
  "function floorPrice() view returns (uint256)",
  "function tickSpacing() view returns (uint256)",
  "function totalSupply() view returns (uint128)",
  "function startBlock() view returns (uint64)",
  "function endBlock() view returns (uint64)",
  "function claimBlock() view returns (uint64)",
  "function clearingPrice() view returns (uint256)",
  "function currencyRaised() view returns (uint256)",
  "function nextBidId() view returns (uint256)",
  "function validationHook() view returns (address)",
  "event BidSubmitted(uint256 indexed id, address indexed owner, uint256 priceQ96, uint128 amount)",
]);
const mandateMirrorAbi = parseAbi(["function mandateOf(address) view returns (bool set, uint256 maxPrice, uint256 maxExposure)"]);
const hookAbi = parseAbi(["function spent(address) view returns (uint256)"]);
const textAbi = parseAbi(["function text(bytes32 node, string key) view returns (string)"]);

export interface RealChainDeps {
  hedera: PublicClient;
  sepolia: PublicClient;
  hederaRpcUrl: string;
  mirrorOrigin: string;
  mandateMirror: `0x${string}`;
  ensResolver: `0x${string}`;
}

const asStrings = (o: Record<string, unknown>): Record<string, string> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : String(v)]));

export function realChainReader(d: RealChainDeps): ChainReader {
  const r = <T>(address: string, abi: any, functionName: string, args: unknown[] = []) => d.hedera.readContract({ address: address as `0x${string}`, abi, functionName, args } as never) as Promise<T>;

  async function logs(address: string, abi: any, eventName: string) {
    const out: Array<Record<string, string>> = [];
    let next: string | null = `/api/v1/contracts/${address}/results/logs?order=asc&limit=100`;
    for (let page = 0; page < 10 && next; page++) {
      const res = await fetch(`${d.mirrorOrigin}${next}`);
      if (!res.ok) throw new Error(`mirror node ${res.status} for logs of ${address}`);
      const j = (await res.json()) as { logs: Array<{ topics: Hex[]; data: Hex; timestamp: string; transaction_hash: string }>; links?: { next?: string | null } };
      for (const l of j.logs) {
        try {
          const ev = decodeEventLog({ abi, topics: l.topics as [Hex, ...Hex[]], data: l.data }) as unknown as { eventName: string; args: Record<string, unknown> };
          if (ev.eventName !== eventName) continue;
          out.push({ ...asStrings(ev.args), atS: l.timestamp.split(".")[0], txHash: l.transaction_hash });
        } catch {
          // another event of the same contract
        }
      }
      next = j.links?.next ?? null;
    }
    return out;
  }

  /** The bond this chip backed in the registry before this one, if this trust contract names one and the chip was pledged there. */
  async function earlierBond(trust: string, ekHash: string): Promise<EarlierBond | null> {
    const ZERO = "0x0000000000000000000000000000000000000000";
    let registry: string;
    try {
      registry = await r<string>(trust, trustAbi, "predecessor");
    } catch {
      return null; // the first registry has no predecessor getter
    }
    if (!registry || registry.toLowerCase() === ZERO) return null;
    const bond = await r<string>(registry, trustAbi, "pledgedTo", [ekHash]);
    if (!bond || bond.toLowerCase() === ZERO) return null;
    const names = ["couponsDone", "couponCount", "arrears", "totalCredited", "totalToDistributor"];
    const [vals, paid] = await Promise.all([
      Promise.all(names.map((n) => r<bigint>(bond, servicerAbi, n))),
      logs(bond, servicerAbi, "CouponPaid"),
    ]);
    const [couponsDone, couponCount, arrears, totalCredited, totalToDistributor] = vals.map(String);
    return { registry, bond, couponsDone, couponCount, arrears, totalCreditedTinybar: totalCredited, totalToDistributorTinybar: totalToDistributor, ...couponHistory(paid) };
  }

  return {
    blockNumber: () => d.hedera.getBlockNumber(),
    async servicer(addr) {
      const names = ["issuer", "operator", "vault", "distributor", "period", "couponCount", "couponDue", "reserve", "operatorOwed", "arrears", "sweep", "running", "couponsDone", "nextCouponAt", "totalCredited", "totalToOperator", "totalToDistributor", "target"];
      const vals = await Promise.all(names.map((n) => r<unknown>(addr, servicerAbi, n)));
      return Object.fromEntries(names.map((n, i) => [n, typeof vals[i] === "boolean" ? vals[i] : String(vals[i])])) as Record<string, string | boolean>;
    },
    async bond(addr) {
      const [name, decimals, totalSupply, details] = await Promise.all([r<string>(addr, bondAbi, "name"), r<number>(addr, bondAbi, "decimals"), r<bigint>(addr, bondAbi, "totalSupply"), r<{ currency: string; nominalValue: bigint; nominalValueDecimals: number; startingDate: bigint; maturityDate: bigint }>(addr, bondAbi, "getBondDetails")]);
      return { name, decimals: String(decimals), totalSupplyRaw: totalSupply.toString(), currencyHex: details.currency, nominalValue: details.nominalValue.toString(), nominalValueDecimals: String(details.nominalValueDecimals), startingDateS: details.startingDate.toString(), maturityDateS: details.maturityDate.toString() };
    },
    async auction(addr) {
      const names = ["floorPrice", "tickSpacing", "totalSupply", "startBlock", "endBlock", "claimBlock", "clearingPrice", "currencyRaised", "nextBidId"];
      const vals = await Promise.all(names.map((n) => r<bigint>(addr, auctionAbi, n)));
      const o = Object.fromEntries(names.map((n, i) => [n, vals[i].toString()]));
      return { floorPriceQ96: o.floorPrice, tickSpacingQ96: o.tickSpacing, clearingPriceQ96: o.clearingPrice, supplyRaw: o.totalSupply, startBlock: o.startBlock, endBlock: o.endBlock, claimBlock: o.claimBlock, currencyRaisedTinybar: o.currencyRaised, nextBidId: o.nextBidId, q96: (1n << 96n).toString(), tokenUnitRaw: "1000000" };
    },
    async mandateOnChain(agentEvm) {
      const [set, maxPrice, maxExposure] = await r<[boolean, bigint, bigint]>(d.mandateMirror, mandateMirrorAbi, "mandateOf", [agentEvm]);
      return { set, maxPricePerToken: maxPrice.toString(), maxExposure: maxExposure.toString() };
    },
    hookSpent: async (hook, agentEvm) => (await r<bigint>(hook, hookAbi, "spent", [agentEvm])).toString(),
    hookOf: (auction) => r<string>(auction, auctionAbi, "validationHook"),
    async hookRevenueLimit(hook) {
      // A MandateValidationHook has no revenueLimit(); reading it reverts, which means "no limit".
      try {
        const [committed, limit, bps, source] = await Promise.all([
          r<bigint>(hook, hookAbi, "totalCommitted"), r<bigint>(hook, hookAbi, "revenueLimit"), r<bigint>(hook, hookAbi, "revenueMultipleBps"), r<string>(hook, hookAbi, "revenue"),
        ]);
        return { committedTinybar: committed.toString(), limitTinybar: limit.toString(), multipleBps: bps.toString(), revenueSource: source };
      } catch {
        return null;
      }
    },
    async ensMandate(ensName) {
      const node = namehash(ensName);
      const read = (key: string) => d.sepolia.readContract({ address: d.ensResolver, abi: textAbi, functionName: "text", args: [node, key] });
      const [maxPrice, maxExposure] = await Promise.all([read("mandate.max-price"), read("mandate.max-exposure")]);
      return { maxPrice, maxExposure };
    },
    tinybarPerUsd: async () => (await hederaRateSource(d.hederaRpcUrl).tinycentsToTinybars(100n * 100_000_000n)).toString(),
    batchEvents: (servicer) => logs(servicer, servicerAbi, "BatchSettled"),
    bidEvents: (auction) => logs(auction, auctionAbi, "BidSubmitted"),
    async chip(servicer) {
      const [trust, ekHash] = await Promise.all([r<string>(servicer, servicerAbi, "trust"), r<string>(servicer, servicerAbi, "ekHash")]);
      const [ekVerified, challenged, bound, seedRevealed, pledged] = await Promise.all(
        ["EkVerified", "Challenged", "Bound", "SeedRevealed", "Pledged"].map((n) => logs(trust, trustAbi, n)),
      );
      return { ...chipFacts({ trust, ekHash, servicer }, { ekVerified, challenged, bound, seedRevealed, pledged }), earlierBond: await earlierBond(trust, ekHash) };
    },
  };
}
