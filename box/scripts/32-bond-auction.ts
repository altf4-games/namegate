// Runs a Uniswap CCA for the real NameGate bond (NGB) on Hedera testnet, with the mandate hook attached and two lender
// agents bidding under different mandates. Stages (run `npm run box:auction -- <stage>`):
//
//   prepare  deploy the hook, issue the bond to the seller.                               (no CCIP needed)
//   plan     fix the auction's parameters (start block far enough ahead for CCIP) and predict its address with the
//            factory's own getAddress, so its ENS name can be registered before the contract exists.
//   wait     poll until the agents, the seller and the auction are authorised by the compliance mirror AND the agents
//            have mandates on the mandate mirror.
//   open     create the auction from the planned parameters, check it landed at the predicted address, bind the hook,
//            fund it, notify it.
//   bids     the four bids: one allowed and one over the price cap, one allowed and one over the exposure cap.
//   settle   after the auction ends: checkpoint, exit, claim, sweep. Reads every balance back.
//   revoke   revoke the earlier fabricated-node attestation for the seller (left over from the first attempt).
//
// Everyone who touches the bond is authorised the real way: an ENS name under namegate.eth whose owner is that address,
// with compliance records read by NameGate's beacon and carried over CCIP (the two agents, the seller account and the
// auction contract; the issuer acts as KYC provider for the last two, which are venues, not people).
// The CCA factory is the one deployed unmodified during the smoke tests; it has no protocol fee controller.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createWalletClient, encodeAbiParameters, encodeDeployData, http, keccak256, namehash, parseAbi, parseAbiParameters, parseEventLogs, toHex, type Abi } from "viem";
import { sepolia } from "viem/chains";
import { publicClient as sepoliaPublic } from "../../ens/src/client.js";
import { permissionedResolverAbi } from "../../ens/src/abi.js";
import { privateKeyToAccount } from "viem/accounts";
import { getIssuerAccount, getWalletClient, publicClient as hederaPublicRaw } from "../../hedera/src/client.js";
import { bondErc20Abi } from "../../hedera/src/abi.js";
import { normalizePrivateKey } from "../../shared/src/normalizePrivateKey.js";
import { publicClient, report, mirrorRevertData, walletFromEnv } from "../src/chain.js";
import { withGasPriceRetry } from "../src/gasRetry.js";
import { AccountId, Hbar, TransferTransaction } from "@hashgraph/sdk";
import { hederaClient } from "../service/hcsHedera.js";
import { auctionAbi, factoryAbi, hookAbi, decodeAuctionRevert, evenSteps, CCA_FACTORY_TESTNET, Q96, exitPlan } from "../src/auction.js";

// AUCTION_STATE_FILE lets a second auction keep its own state beside the first (a path, relative to box/ or absolute).
const STATE = process.env.AUCTION_STATE_FILE ? fileURLToPath(new URL(process.env.AUCTION_STATE_FILE, new URL("../", import.meta.url))) : fileURLToPath(new URL("../auction-state.json", import.meta.url));
const need = (n: string) => {
  const v = process.env[n];
  if (!v) throw new Error(`Missing ${n}`);
  return v as `0x${string}`;
};
const load = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../out/${name}.sol/${name}.json`, import.meta.url)), "utf-8")) as { abi: Abi; bytecode: { object: `0x${string}` } };
const state = (): Record<string, string> => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {});
const save = (patch: Record<string, string>) => writeFileSync(STATE, JSON.stringify({ ...state(), ...patch }, null, 2) + "\n");

// Economics: 5 whole NGB (6 decimals) at a floor of 0.1 HBAR per token. Prices below are tinybar per RAW unit (1e6 raw = 1 token).
const TOKEN_UNIT = 1_000_000n;
const SUPPLY_RAW = BigInt(process.env.AUCTION_SUPPLY_RAW ?? "5000000");
const TICK = Q96 / 10n; // 1 tinybar per raw unit would be Q96; the tick is a tenth of that
const FLOOR = TICK * 100n; // ≈ 10 tinybar per raw unit = 0.1 HBAR per token
const GAS_BID = 900_000n;
const AUCTION_BLOCKS = BigInt(process.env.AUCTION_BLOCKS ?? "80"); // must divide 10,000,000 evenly; see evenSteps

const mirrorAbi = parseAbi([
  "function isAuthorized(address) view returns (bool)",
  "function attestationThreshold() view returns (uint256)",
  "function submitAttestation((bytes32 node, address owner, bool authorized, string kyc, string jurisdiction, string accreditationExpiry, string lockupUntil, uint64 lockupUntilTimestamp, uint64 nameExpiry, uint256 attestedAt) a, bytes[] signatures)",
]);
const erc20TransferAbi = parseAbi(["function transfer(address to, uint256 value) returns (bool)"]);
const mandateAbi = parseAbi(["function mandateOf(address) view returns (bool set, uint256 maxPrice, uint256 maxExposure)"]);

const agents = () => ({
  a: { label: "lendera", account: privateKeyToAccount(normalizePrivateKey(need("LENDER_A_PRIVATE_KEY"), "LENDER_A_PRIVATE_KEY")) },
  b: { label: "lenderb", account: privateKeyToAccount(normalizePrivateKey(need("LENDER_B_PRIVATE_KEY"), "LENDER_B_PRIVATE_KEY")) },
});

/** Authorise (or revoke) an address on the compliance mirror through the threshold-attestation path. */
async function attest(who: `0x${string}`, tag: string, authorized: boolean, realNode?: `0x${string}`) {
  const mirror = need("MIRROR_ADDRESS");
  const op = getIssuerAccount();
  const wallet = getWalletClient();
  const block = await publicClient.getBlock();
  const value = {
    node: realNode ?? keccak256(toHex(`boxbond:${tag}`)),
    owner: who,
    authorized,
    kyc: "verified",
    jurisdiction: "US",
    accreditationExpiry: "2027-03-01",
    lockupUntil: "2026-01-01",
    lockupUntilTimestamp: 1767225600n,
    nameExpiry: realNode ? 1803859200n : 1835740800n, // the real names expire 2027-03-01
    attestedAt: block.timestamp,
  } as const;
  const threshold = Number(await publicClient.readContract({ address: mirror, abi: mirrorAbi, functionName: "attestationThreshold" }));
  const keys = [need("ATTESTATION_SIGNER_1_KEY"), need("ATTESTATION_SIGNER_2_KEY"), need("ATTESTATION_SIGNER_3_KEY")].slice(0, threshold);
  const signed = await Promise.all(
    keys.map(async (k) => {
      const acct = privateKeyToAccount(normalizePrivateKey(k, "ATTESTATION_SIGNER_KEY"));
      const signature = await acct.signTypedData({
        domain: { name: "NameGateENSComplianceMirror", version: "1", chainId: 296, verifyingContract: mirror },
        types: {
          ComplianceAttestation: [
            { name: "node", type: "bytes32" }, { name: "owner", type: "address" }, { name: "authorized", type: "bool" },
            { name: "kyc", type: "string" }, { name: "jurisdiction", type: "string" }, { name: "accreditationExpiry", type: "string" },
            { name: "lockupUntil", type: "string" }, { name: "lockupUntilTimestamp", type: "uint64" }, { name: "nameExpiry", type: "uint64" },
            { name: "attestedAt", type: "uint256" },
          ],
        },
        primaryType: "ComplianceAttestation",
        message: value,
      });
      return { address: acct.address.toLowerCase(), signature };
    }),
  );
  signed.sort((x, y) => (x.address < y.address ? -1 : 1));
  const o = await report(`attest ${tag} authorized=${authorized}`, () =>
    wallet.writeContract({ address: mirror, abi: mirrorAbi, functionName: "submitAttestation", args: [value, signed.map((s) => s.signature)], account: op, chain: undefined, gas: 400_000n }),
  );
  if (o.status !== "success") throw new Error("attestation reverted");
  const now = await publicClient.readContract({ address: mirror, abi: mirrorAbi, functionName: "isAuthorized", args: [who] });
  if (now !== authorized) throw new Error(`mirror.isAuthorized(${who}) = ${now}, expected ${authorized}`);
  console.log(`         mirror.isAuthorized(${who}) = ${now} (read back)`);
}

type Sent = { hash: `0x${string}`; ok: boolean; gas: bigint; revert?: string };
async function send(label: string, fn: () => Promise<`0x${string}`>): Promise<Sent> {
  const hash = await withGasPriceRetry(fn);
  const r = await publicClient.waitForTransactionReceipt({ hash });
  const out: Sent = { hash, ok: r.status === "success", gas: r.gasUsed };
  if (!out.ok) {
    const data = await mirrorRevertData(hash);
    out.revert = data ? decodeAuctionRevert(data) : "revert data not available";
  }
  console.log(`${out.ok ? "OK      " : "REVERTED"} ${label}  gas ${out.gas}${out.revert ? `\n         → ${out.revert}` : ""}\n         tx ${hash}`);
  return out;
}

async function prepare() {
  const op = getIssuerAccount();
  const wallet = getWalletClient();
  const bond = need("BOND_ADDRESS");
  if (!state().hook) {
    // HOOK_KIND=revenue deploys RevenueBackedHook: the mandate checks plus a cap on everything committed at
    // REVENUE_MULTIPLE_BPS (default 10,000 = 1x) of the revenue the servicer credited from TPM-signed batches.
    const revenueKind = process.env.HOOK_KIND === "revenue";
    const name = revenueKind ? "RevenueBackedHook" : "MandateValidationHook";
    const hookArt = load(name);
    const servicer = (process.env.BOND_SERVICER_ADDRESS ?? "0x1349632fef7db1070061e5d76c3d2bcff52ecef6") as `0x${string}`;
    const args = revenueKind
      ? [need("MANDATE_MIRROR_ADDRESS"), need("MIRROR_ADDRESS"), servicer, TOKEN_UNIT, BigInt(process.env.REVENUE_MULTIPLE_BPS ?? "10000")]
      : [need("MANDATE_MIRROR_ADDRESS"), need("MIRROR_ADDRESS"), TOKEN_UNIT];
    const data = encodeDeployData({ abi: hookArt.abi, bytecode: hookArt.bytecode.object, args });
    const d = await report(`deploy ${name}`, () => wallet.sendTransaction({ account: op, chain: undefined, data, gas: 2_500_000n }));
    if (d.status !== "success") throw new Error("hook deployment reverted");
    const hook = (await publicClient.getTransactionReceipt({ hash: d.hash })).contractAddress!;
    save({ hook, hookKind: name });
    console.log(`hook ${hook} (${name})`);
  }
  const balance = (await publicClient.readContract({ address: bond, abi: bondErc20Abi, functionName: "balanceOf", args: [op.address] })) as bigint;
  if (balance < SUPPLY_RAW) {
    const supplyBefore = await publicClient.readContract({ address: bond, abi: bondErc20Abi, functionName: "totalSupply" });
    const o = await report("issue 5 NGB to the seller", () =>
      wallet.writeContract({ address: bond, abi: bondErc20Abi, functionName: "issue", args: [op.address, SUPPLY_RAW - balance, "0x"], account: op, chain: undefined, gas: 3_600_000n }),
    );
    if (o.status !== "success") throw new Error("issue reverted");
    const supplyAfter = await publicClient.readContract({ address: bond, abi: bondErc20Abi, functionName: "totalSupply" });
    console.log(`bond supply ${supplyBefore} → ${supplyAfter} raw (read back)`);
  }
  console.log(`seller holds ${await publicClient.readContract({ address: bond, abi: bondErc20Abi, functionName: "balanceOf", args: [op.address] })} raw NGB`);
}

async function ready(): Promise<boolean> {
  const { a, b } = agents();
  let ok = true;
  for (const ag of [a, b]) {
    const eligible = await publicClient.readContract({ address: need("MIRROR_ADDRESS"), abi: mirrorAbi, functionName: "isAuthorized", args: [ag.account.address] });
    const [set, maxPrice, maxExposure] = await publicClient.readContract({ address: need("MANDATE_MIRROR_ADDRESS"), abi: mandateAbi, functionName: "mandateOf", args: [ag.account.address] });
    console.log(`${ag.label} ${ag.account.address}: eligible=${eligible} mandate set=${set} maxPrice=${maxPrice} maxExposure=${maxExposure}`);
    ok &&= eligible && set;
  }
  const venues: [string, `0x${string}` | undefined][] = [["seller", getIssuerAccount().address], ["auction", state().predictedAuction as `0x${string}` | undefined]];
  for (const [name, addr] of venues) {
    if (!addr) { console.log(`${name}: not planned yet`); ok = false; continue; }
    const eligible = await publicClient.readContract({ address: need("MIRROR_ADDRESS"), abi: mirrorAbi, functionName: "isAuthorized", args: [addr] });
    console.log(`${name} ${addr}: eligible=${eligible}`);
    ok &&= eligible;
  }
  return ok;
}

async function waitReady() {
  const deadline = Date.now() + 40 * 60_000;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error("agents not ready after 40 minutes");
    await new Promise((r) => setTimeout(r, 30_000));
  }
  console.log("agents, seller and auction are authorised, and the agents have mandates, all from ENS over CCIP");
}

const configTypes = parseAbiParameters("(address currency, address tokensRecipient, address fundsRecipient, uint64 startBlock, uint64 endBlock, uint64 claimBlock, uint256 tickSpacing, address validationHook, uint256 floorPrice, uint128 requiredCurrencyRaised, bytes auctionStepsData)");
const getAddressAbi = parseAbi(["function getAddress(address token, uint256 amount, bytes configData, bytes32 salt, address sender) view returns (address)"]);

async function plan() {
  const op = getIssuerAccount();
  const bond = need("BOND_ADDRESS");
  const hook = state().hook as `0x${string}`;
  if (!hook) throw new Error("run prepare first");
  const lead = BigInt(process.env.AUCTION_LEAD_BLOCKS ?? "800"); // 2 s blocks: 800 is about 27 minutes, to cover CCIP
  const cur = await publicClient.getBlockNumber();
  const start = cur + lead;
  const end = start + AUCTION_BLOCKS;
  const params = {
    currency: "0x0000000000000000000000000000000000000000" as `0x${string}`,
    tokensRecipient: op.address, fundsRecipient: op.address,
    startBlock: start, endBlock: end, claimBlock: end,
    tickSpacing: TICK, validationHook: hook, floorPrice: FLOOR, requiredCurrencyRaised: 1n, auctionStepsData: evenSteps(AUCTION_BLOCKS),
  };
  const config = encodeAbiParameters(configTypes, [params as never]);
  const salt = keccak256(toHex(`boxbond-auction-${Date.now()}`));
  const predicted = await publicClient.readContract({ address: CCA_FACTORY_TESTNET, abi: getAddressAbi, functionName: "getAddress", args: [bond, SUPPLY_RAW, config, salt, op.address] });
  save({ config, salt, predictedAuction: predicted, startBlock: start.toString(), endBlock: end.toString() });
  console.log(`planned: auction ${predicted}, blocks ${start}..${end} (now ${cur}), sender ${op.address}`);
}

async function open() {
  const op = getIssuerAccount();
  const wallet = getWalletClient();
  const bond = need("BOND_ADDRESS");
  const hook = state().hook as `0x${string}`;
  const st = state();
  if (!st.config || !st.predictedAuction) throw new Error("run plan first");
  const cur = await publicClient.getBlockNumber();
  if (cur + 3n >= BigInt(st.startBlock!)) throw new Error(`the planned start block ${st.startBlock} is too close or past (now ${cur}); run plan again`);
  const c = await report("factory.create (auction for the real bond, hook attached)", () =>
    wallet.writeContract({ address: CCA_FACTORY_TESTNET, abi: factoryAbi, functionName: "create", args: [bond, SUPPLY_RAW, st.config as `0x${string}`, st.salt as `0x${string}`], account: op, chain: undefined, gas: 4_500_000n }),
  );
  if (c.status !== "success") throw new Error("create reverted");
  const receipt = await publicClient.getTransactionReceipt({ hash: c.hash });
  const ev = parseEventLogs({ abi: factoryAbi, logs: receipt.logs, eventName: "AuctionCreated" })[0];
  const auction = ev.args.auction as `0x${string}`;
  if (auction.toLowerCase() !== st.predictedAuction.toLowerCase()) throw new Error(`auction landed at ${auction}, not the predicted ${st.predictedAuction}`);
  save({ auction });
  console.log(`auction ${auction} (the address its ENS name was registered for), blocks ${st.startBlock}..${st.endBlock}`);

  const bind = await report("hook.bindAuction", () => wallet.writeContract({ address: hook, abi: hookAbi, functionName: "bindAuction", args: [auction], account: op, chain: undefined, gas: 150_000n }));
  if (bind.status !== "success") throw new Error("bind reverted");
  const t = await report("transfer 5 NGB to the auction", () =>
    wallet.writeContract({ address: bond, abi: erc20TransferAbi, functionName: "transfer", args: [auction, SUPPLY_RAW], account: op, chain: undefined, gas: 2_000_000n }),
  );
  if (t.status !== "success") throw new Error("token transfer reverted");
  const n = await report("auction.onTokensReceived", () => wallet.writeContract({ address: auction, abi: auctionAbi, functionName: "onTokensReceived", account: op, chain: undefined, gas: 300_000n }));
  if (n.status !== "success") throw new Error("onTokensReceived reverted");
}

async function waitForBlock(target: bigint) {
  while ((await publicClient.getBlockNumber()) < target) await new Promise((r) => setTimeout(r, 2000));
}

async function bidAs(who: "a" | "b", label: string, priceQ96: bigint, amountTinybar: bigint) {
  const ag = agents()[who];
  const wallet = walletFromEnv(who === "a" ? "LENDER_A_PRIVATE_KEY" : "LENDER_B_PRIVATE_KEY");
  const auction = state().auction as `0x${string}`;
  return send(`${ag.label}: ${label}`, () =>
    wallet.client.writeContract({
      address: auction, abi: auctionAbi, functionName: "submitBid",
      args: [priceQ96, amountTinybar, ag.account.address, "0x"],
      value: amountTinybar * 10_000_000_000n, // tinybar to wei for the RPC
      account: wallet.account, chain: undefined, gas: GAS_BID,
    }),
  );
}

async function bids() {
  const auction = state().auction as `0x${string}`;
  const hook = state().hook as `0x${string}`;
  await waitForBlock(BigInt(state().startBlock!) + 1n);
  const spentOf = (who: `0x${string}`) => publicClient.readContract({ address: hook, abi: hookAbi, functionName: "spent", args: [who] });
  const { a, b } = agents();
  console.log(`caps: lendera ≤ 30 tinybar/raw (0.3 HBAR/token), 3 HBAR total; lenderb ≤ 20 tinybar/raw (0.2 HBAR/token), 1 HBAR total`);
  const results: Record<string, Sent> = {};
  // lendera, inside her mandate: 3x floor (30 tinybar/raw), 0.5 HBAR.
  results.aAllowed = await bidAs("a", "in-mandate bid (max 3x floor, 0.5 HBAR)", FLOOR * 3n, 50_000_000n);
  // lenderb asks for 3x floor, above his 2x cap.
  results.bOverPrice = await bidAs("b", "over-price-cap bid (max 3x floor, 0.1 HBAR)", FLOOR * 3n, 10_000_000n);
  // lendera asks for 3 HBAR when 0.5 is spent and the cap is 3 in total.
  results.aOverExposure = await bidAs("a", "over-exposure bid (3 HBAR on top of 0.5 spent, cap 3 total)", FLOOR * 3n, 300_000_000n);
  // lenderb, inside his mandate: 2x floor, 0.3 HBAR.
  results.bAllowed = await bidAs("b", "in-mandate bid (max 2x floor, 0.3 HBAR)", FLOOR * 2n, 30_000_000n);
  console.log(`hook exposure: lendera ${await spentOf(a.account.address)}, lenderb ${await spentOf(b.account.address)} tinybar (read back)`);
  console.log(`auction balance ${await publicClient.getBalance({ address: auction })} wei; clearing price ${await publicClient.readContract({ address: auction, abi: auctionAbi, functionName: "clearingPrice" })}`);
  save({ bidTxs: JSON.stringify(Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { hash: v.hash, ok: v.ok, revert: v.revert }]))) });
}

async function settle() {
  const auction = state().auction as `0x${string}`;
  const bond = need("BOND_ADDRESS");
  const op = getIssuerAccount();
  const wallet = getWalletClient();
  const end = BigInt(state().endBlock!);
  await waitForBlock(end + 1n);
  const cp = await send("checkpoint", () => wallet.writeContract({ address: auction, abi: auctionAbi, functionName: "checkpoint", account: op, chain: undefined, gas: 600_000n }));
  if (!cp.ok) throw new Error("checkpoint reverted");
  const clearing = await publicClient.readContract({ address: auction, abi: auctionAbi, functionName: "clearingPrice" });
  console.log(`final clearing price ${clearing} (floor ${FLOOR}; ${(Number(clearing) / Number(FLOOR)).toFixed(3)}x)`);
  const count = (await publicClient.readContract({ address: auction, abi: auctionAbi, functionName: "nextBidId" })) as bigint;
  const { a, b } = agents();
  const owners: Record<string, "a" | "b"> = {};
  const logs = await publicClient.getContractEvents({ address: auction, abi: auctionAbi, eventName: "BidSubmitted", fromBlock: BigInt(state().startBlock!) - 5n });
  for (const l of logs) owners[String(l.args.id)] = (l.args.owner as string).toLowerCase() === a.account.address.toLowerCase() ? "a" : "b";
  // Checkpoint history (the exit hints are block numbers taken from it).
  const cpLogs = await publicClient.getContractEvents({ address: auction, abi: auctionAbi, eventName: "CheckpointUpdated", fromBlock: BigInt(state().startBlock!) - 5n });
  const points = cpLogs.map((l) => ({ block: l.args.blockNumber as bigint, clearingPriceQ96: l.args.clearingPriceQ96 as bigint }));
  for (let id = 0n; id < count; id++) {
    const who = owners[String(id)];
    const w = walletFromEnv(who === "a" ? "LENDER_A_PRIVATE_KEY" : "LENDER_B_PRIVATE_KEY");
    const bid = (await publicClient.readContract({ address: auction, abi: auctionAbi, functionName: "bids", args: [id] })) as { startBlock: bigint; maxPrice: bigint };
    const plan = exitPlan(points, { maxPrice: bid.maxPrice, startBlock: bid.startBlock }, clearing as bigint);
    if (plan.kind === "full") {
      await send(`exitBid ${id} (${who === "a" ? a.label : b.label})`, () => w.client.writeContract({ address: auction, abi: auctionAbi, functionName: "exitBid", args: [id], account: w.account, chain: undefined, gas: 400_000n }));
    } else {
      await send(`exitPartiallyFilledBid ${id} (${who === "a" ? a.label : b.label}) hints lastFullyFilled=${plan.lastFullyFilledBlock} outbid=${plan.outbidBlock}`, () => w.client.writeContract({ address: auction, abi: auctionAbi, functionName: "exitPartiallyFilledBid", args: [id, plan.lastFullyFilledBlock, plan.outbidBlock], account: w.account, chain: undefined, gas: 400_000n }));
    }
    await send(`claimTokens ${id}`, () => w.client.writeContract({ address: auction, abi: auctionAbi, functionName: "claimTokens", args: [id], account: w.account, chain: undefined, gas: 500_000n }));
  }
  await send("sweepCurrency", () => wallet.writeContract({ address: auction, abi: auctionAbi, functionName: "sweepCurrency", account: op, chain: undefined, gas: 400_000n }));
  await send("sweepUnsoldTokens", () => wallet.writeContract({ address: auction, abi: auctionAbi, functionName: "sweepUnsoldTokens", account: op, chain: undefined, gas: 1_500_000n }));
  const bal = (x: `0x${string}`) => publicClient.readContract({ address: bond, abi: bondErc20Abi, functionName: "balanceOf", args: [x] });
  console.log(`NGB balances (raw): lendera ${await bal(a.account.address)}, lenderb ${await bal(b.account.address)}, seller ${await bal(op.address)}, auction ${await bal(auction)}`);
  console.log(`auction HBAR left: ${await publicClient.getBalance({ address: auction })} wei`);
}

async function revoke() {
  const op = getIssuerAccount();
  await attest(op.address, "seller", false);
}


// ---------------------------------------------------------------------------------------------------------------
// Second run: the fast path, the CCIP window, a bid at the clearing price, and a stuck claim.
// ---------------------------------------------------------------------------------------------------------------

const ist = () => new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour12: false }) + " IST";
const mandateMirrorAbi = parseAbi([
  "function mandateOf(address) view returns (bool set, uint256 maxPrice, uint256 maxExposure)",
  "function appliedAtOf(address) view returns (uint256)",
  "function submitAttestation((bytes32 node, address owner, bool valid, uint256 maxPrice, uint256 maxExposure, uint256 attestedAt) a, bytes[] signatures)",
]);
const nodeOf = (label: string) => namehash(`${label}.namegate.eth`);

/** Change an agent's mandate on the mandate mirror through its threshold-attestation path (the fast, more centralised path). */
async function attestMandate(label: string, owner: `0x${string}`, maxPrice: bigint, maxExposure: bigint) {
  const mirror = need("MANDATE_MIRROR_ADDRESS");
  const wallet = getWalletClient();
  const op = getIssuerAccount();
  const block = await publicClient.getBlock();
  const value = { node: nodeOf(label), owner, valid: true, maxPrice, maxExposure, attestedAt: block.timestamp } as const;
  const threshold = Number(await publicClient.readContract({ address: mirror, abi: parseAbi(["function attestationThreshold() view returns (uint256)"]), functionName: "attestationThreshold" }));
  const keys = [need("ATTESTATION_SIGNER_1_KEY"), need("ATTESTATION_SIGNER_2_KEY"), need("ATTESTATION_SIGNER_3_KEY")].slice(0, threshold);
  const signed = await Promise.all(keys.map(async (k) => {
    const acct = privateKeyToAccount(normalizePrivateKey(k, "ATTESTATION_SIGNER_KEY"));
    const signature = await acct.signTypedData({
      domain: { name: "BoxBondMandateMirror", version: "1", chainId: 296, verifyingContract: mirror },
      types: { MandateAttestation: [
        { name: "node", type: "bytes32" }, { name: "owner", type: "address" }, { name: "valid", type: "bool" },
        { name: "maxPrice", type: "uint256" }, { name: "maxExposure", type: "uint256" }, { name: "attestedAt", type: "uint256" } ] },
      primaryType: "MandateAttestation",
      message: value,
    });
    return { address: acct.address.toLowerCase(), signature };
  }));
  signed.sort((x, y) => (x.address < y.address ? -1 : 1));
  const o = await report(`attest mandate ${label}: maxPrice ${maxPrice}, maxExposure ${maxExposure} (${ist()})`, () =>
    wallet.writeContract({ address: mirror, abi: mandateMirrorAbi, functionName: "submitAttestation", args: [value, signed.map((x) => x.signature)], account: op, chain: undefined, gas: 400_000n }));
  if (o.status !== "success") throw new Error("mandate attestation reverted");
  const [set, p, e] = await publicClient.readContract({ address: mirror, abi: mandateMirrorAbi, functionName: "mandateOf", args: [owner] });
  console.log(`         mirror.mandateOf(${label}) = set ${set}, maxPrice ${p}, maxExposure ${e} (read back)`);
  if (p !== maxPrice || e !== maxExposure) throw new Error("mirror does not show the attested mandate");
}

const sepoliaMandateAbi = [
  { type: "function", name: "quote", stateMutability: "view", inputs: [{ name: "label", type: "string" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "publish", stateMutability: "payable", inputs: [{ name: "label", type: "string" }], outputs: [{ type: "bytes32" }] },
] as const;

/** The human changes the mandate in ENS (their own key) and publishes it; CCIP carries it to Hedera. */
async function humanSets(label: string, humanEnv: string, maxPrice: string, maxExposure: string) {
  const human = privateKeyToAccount(normalizePrivateKey(need(humanEnv), humanEnv));
  const wallet = createWalletClient({ account: human, chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) });
  const resolver = need("ISSUER_RESOLVER_ADDRESS");
  const beacon = need("MANDATE_BEACON_ADDRESS");
  const node = nodeOf(label);
  const go = async (what: string, fn: () => Promise<`0x${string}`>) => {
    let hash: `0x${string}` | undefined;
    for (let i = 0; i < 12 && !hash; i++) {
      try { hash = await fn(); } catch (e) { if (!/in-flight transaction limit/i.test((e as Error).message ?? "")) throw e; await new Promise((r) => setTimeout(r, 6000)); }
    }
    if (!hash) throw new Error(`${what} refused`);
    await sepoliaPublic.waitForTransactionReceipt({ hash });
    console.log(`OK       ${what}  tx ${hash}`);
  };
  await go(`${label}: human writes mandate.max-price=${maxPrice}`, () => wallet.writeContract({ address: resolver, abi: permissionedResolverAbi, functionName: "setText", args: [node, "mandate.max-price", maxPrice], chain: sepolia, account: human }));
  await go(`${label}: human writes mandate.max-exposure=${maxExposure}`, () => wallet.writeContract({ address: resolver, abi: permissionedResolverAbi, functionName: "setText", args: [node, "mandate.max-exposure", maxExposure], chain: sepolia, account: human }));
  const fee = await sepoliaPublic.readContract({ address: beacon, abi: sepoliaMandateAbi, functionName: "quote", args: [label] });
  await go(`${label}: human publishes the mandate over CCIP (${ist()})`, () => wallet.writeContract({ address: beacon, abi: sepoliaMandateAbi, functionName: "publish", args: [label], value: fee + fee / 5n, chain: sepolia, account: human }));
}

async function window() {
  const { a, b } = agents();
  const mirror = need("MANDATE_MIRROR_ADDRESS");
  const mandateOfAgent = async (x: `0x${string}`) => (await publicClient.readContract({ address: mirror, abi: mandateMirrorAbi, functionName: "mandateOf", args: [x] }))[1];
  await waitForBlock(BigInt(state().startBlock!) + 1n);
  console.log(`auction open ${ist()}; mandates on the mirror: lendera ${await mandateOfAgent(a.account.address)}, lenderb ${await mandateOfAgent(b.account.address)} tinybar per token`);
  const res: Record<string, Sent> = {};

  // 1. a bid inside the mandate, to have something in the auction.
  res.aFirst = await bidAs("a", "in-mandate bid (max 3x floor, 2 tinybar-million)", FLOOR * 3n, 2_000_000n);

  // 2. a bid at the floor: the clearing price is the floor, so the auction refuses it (and the hook passed it).
  res.aAtClearing = await bidAs("a", "bid at the clearing price (max = floor)", FLOOR, 1_000_000n);

  // 3. the FAST path: lower lendera's price cap by attestation; the very next bid sees the new cap.
  await attestMandate("lendera", a.account.address, 15_000_000n, 300_000_000n);
  res.aAboveNewCap = await bidAs("a", "bid above the attested cap (max 3x floor, cap now 1.5x)", FLOOR * 3n, 1_000_000n);
  res.aWithinNewCap = await bidAs("a", "bid within the attested cap (max 1.5x floor)", FLOOR + FLOOR / 2n, 1_000_000n);

  // 4. the SLOW path: the human lowers lenderb's cap in ENS and publishes; until CCIP delivers, the old cap still applies.
  const publishedAt = Date.now();
  await humanSets("lenderb", "HUMAN_B_PRIVATE_KEY", "12000000", "100000000");
  res.bDuringWindow = await bidAs("b", `bid at the OLD cap, ${Math.round((Date.now() - publishedAt) / 1000)} s after the human lowered it in ENS`, FLOOR * 2n, 1_000_000n);
  const deadline = Date.now() + 28 * 60_000;
  while ((await mandateOfAgent(b.account.address)) !== 12_000_000n) {
    if (Date.now() > deadline) throw new Error("the lowered mandate did not arrive in 28 minutes");
    await new Promise((r) => setTimeout(r, 20_000));
  }
  const lag = Math.round((Date.now() - publishedAt) / 1000);
  console.log(`the lowered mandate reached the Hedera mirror ${lag} s after the human published it (${ist()})`);
  res.bAfterWindow = await bidAs("b", "the same bid after delivery (max 2x floor, cap now 1.2x)", FLOOR * 2n, 1_000_000n);
  const hook = state().hook as `0x${string}`;
  console.log(`hook exposure: lendera ${await publicClient.readContract({ address: hook, abi: hookAbi, functionName: "spent", args: [a.account.address] })}, lenderb ${await publicClient.readContract({ address: hook, abi: hookAbi, functionName: "spent", args: [b.account.address] })} tinybar`);
  save({ windowLagSeconds: String(lag), windowTxs: JSON.stringify(Object.fromEntries(Object.entries(res).map(([k, v]) => [k, { hash: v.hash, ok: v.ok, revert: v.revert }]))) });
}

async function settle2() {
  const auction = state().auction as `0x${string}`;
  const bond = need("BOND_ADDRESS");
  const op = getIssuerAccount();
  const wallet = getWalletClient();
  const { a, b } = agents();
  await waitForBlock(BigInt(state().endBlock!) + 1n);
  const cp = await send("checkpoint", () => wallet.writeContract({ address: auction, abi: auctionAbi, functionName: "checkpoint", account: op, chain: undefined, gas: 600_000n }));
  if (!cp.ok) throw new Error("checkpoint reverted");
  console.log(`final clearing price ${await publicClient.readContract({ address: auction, abi: auctionAbi, functionName: "clearingPrice" })} (floor ${FLOOR})`);
  const logs = await publicClient.getContractEvents({ address: auction, abi: auctionAbi, eventName: "BidSubmitted", fromBlock: BigInt(state().startBlock!) - 5n });
  const bids = logs.map((l) => ({ id: l.args.id as bigint, who: (l.args.owner as string).toLowerCase() === a.account.address.toLowerCase() ? ("a" as const) : ("b" as const) }));
  console.log(`bids that got in: ${bids.map((x) => `${x.id}(${x.who === "a" ? "lendera" : "lenderb"})`).join(", ")}`);
  const w = (who: "a" | "b") => walletFromEnv(who === "a" ? "LENDER_A_PRIVATE_KEY" : "LENDER_B_PRIVATE_KEY");
  for (const x of bids) {
    const ww = w(x.who);
    await send(`exitBid ${x.id}`, () => ww.client.writeContract({ address: auction, abi: auctionAbi, functionName: "exitBid", args: [x.id], account: ww.account, chain: undefined, gas: 400_000n }));
  }
  const bal = (x: `0x${string}`) => publicClient.readContract({ address: bond, abi: bondErc20Abi, functionName: "balanceOf", args: [x] }) as Promise<bigint>;
  // The stuck claim, on the real bond: lenderb loses compliance between bid and claim (by attestation: the fast, centralised path).
  const lenderbBid = bids.find((x) => x.who === "b")!;
  await attest(b.account.address, "lenderb", false, nodeOf("lenderb"));
  const before = await bal(auction);
  const stuck = await send(`claimTokens ${lenderbBid.id} while lenderb is revoked`, () => w("b").client.writeContract({ address: auction, abi: auctionAbi, functionName: "claimTokens", args: [lenderbBid.id], account: w("b").account, chain: undefined, gas: 1_500_000n }));
  console.log(`stuck claim: ok=${stuck.ok}; auction NGB ${before} → ${await bal(auction)}; lenderb NGB ${await bal(b.account.address)} (tokens stay in the auction)`);
  await attest(b.account.address, "lenderb", true, nodeOf("lenderb"));
  await send(`claimTokens ${lenderbBid.id} after re-authorising lenderb`, () => w("b").client.writeContract({ address: auction, abi: auctionAbi, functionName: "claimTokens", args: [lenderbBid.id], account: w("b").account, chain: undefined, gas: 1_500_000n }));
  for (const x of bids.filter((y) => y.who === "a")) {
    const ww = w("a");
    await send(`claimTokens ${x.id} (lendera)`, () => ww.client.writeContract({ address: auction, abi: auctionAbi, functionName: "claimTokens", args: [x.id], account: ww.account, chain: undefined, gas: 1_500_000n }));
  }
  await send("sweepCurrency", () => wallet.writeContract({ address: auction, abi: auctionAbi, functionName: "sweepCurrency", account: op, chain: undefined, gas: 400_000n }));
  await send("sweepUnsoldTokens", () => wallet.writeContract({ address: auction, abi: auctionAbi, functionName: "sweepUnsoldTokens", account: op, chain: undefined, gas: 1_500_000n }));
  console.log(`NGB (raw): lendera ${await bal(a.account.address)}, lenderb ${await bal(b.account.address)}, seller ${await bal(op.address)}, auction ${await bal(auction)}`);
}

/** Put the demo mandates back: lendera by attestation, lenderb by the human in ENS. */
async function restore() {
  const { a } = agents();
  await attestMandate("lendera", a.account.address, 30_000_000n, 300_000_000n);
  await humanSets("lenderb", "HUMAN_B_PRIVATE_KEY", "20000000", "100000000");
}

// ---------------------------------------------------------------------------------------------------------------
// Third run: a rival bidder pushes the clearing price above a lender's price cap, so that the only bids the auction would
// accept are bids the hook must refuse. The rival, and the auction's own eligibility, are authorised through the fast,
// more centralised attestation path (labelled as such in the notes); the lenders' mandates are the ones already on the mirror.
// ---------------------------------------------------------------------------------------------------------------

const RIVAL_FUND_HBAR = BigInt(process.env.RIVAL_FUND_HBAR ?? "5");
const RIVAL_BID_TINYBAR = BigInt(process.env.RIVAL_BID_TINYBAR ?? "200000000"); // 2 HBAR for 5 tokens: a clearing price near 4x floor
const rivalWallet = () => walletFromEnv("RIVAL_PRIVATE_KEY");

/** Authorise the planned auction contract on the compliance mirror (fast path). */
async function authoriseAuction() {
  const planned = state().predictedAuction as `0x${string}` | undefined;
  if (!planned) throw new Error("run plan first");
  await attest(planned, "auction-run4", true);
}

/** Fund the rival from the operator account and give it compliance eligibility and a mandate (fast path). */
async function rivalSetup() {
  const op = getIssuerAccount();
  const wallet = getWalletClient();
  const rival = rivalWallet().account.address;
  const have = await publicClient.getBalance({ address: rival });
  if (have < RIVAL_FUND_HBAR * 10n ** 18n) {
    // An EVM value transfer to an address that has no account yet reverted with INSUFFICIENT_GAS at 100,000 and at 400,000 gas, so
    // the account is created the way the payer wallets were: an SDK transfer to the address's alias.
    const tiny = Number(RIVAL_FUND_HBAR) * 1e8;
    const client = hederaClient({ network: "testnet", accountId: "0.0.10369499", privateKeyHex: normalizePrivateKey(need("HEDERA_OPERATOR_KEY"), "HEDERA_OPERATOR_KEY") });
    const tx = await new TransferTransaction().addHbarTransfer("0.0.10369499", Hbar.fromTinybars(-tiny)).addHbarTransfer(AccountId.fromEvmAddress(0, 0, rival), Hbar.fromTinybars(tiny)).execute(client);
    const rc = await tx.getReceipt(client);
    client.close();
    console.log(`OK       fund the rival with ${RIVAL_FUND_HBAR} HBAR from the operator account (${rc.status.toString()})  tx ${tx.transactionId.toString()}`);
  }
  console.log(`rival ${rival} holds ${await publicClient.getBalance({ address: rival })} wei`);
  await attest(rival, "rival", true);
  await attestMandate("rival", rival, 60_000_000n, 300_000_000n); // up to 0.6 HBAR per token (6x floor), 3 HBAR in all
}

async function rivalBid() {
  const auction = state().auction as `0x${string}`;
  await waitForBlock(BigInt(state().startBlock!) + 1n);
  const w = rivalWallet();
  const r = await send(`rival: bid ${RIVAL_BID_TINYBAR} tinybar at a max of 6x floor`, () =>
    w.client.writeContract({ address: auction, abi: auctionAbi, functionName: "submitBid", args: [FLOOR * 6n, RIVAL_BID_TINYBAR, w.account.address, "0x"], value: RIVAL_BID_TINYBAR * 10_000_000_000n, account: w.account, chain: undefined, gas: GAS_BID }),
  );
  console.log(`clearing price now ${await publicClient.readContract({ address: auction, abi: auctionAbi, functionName: "clearingPrice" })} (floor ${FLOOR}; lendera's cap is 3x floor, lenderb's 2x)`);
  save({ rivalBidTx: r.hash });
}

/** After the end: checkpoint, the rival exits and claims, the seller sweeps. */
async function settleRival() {
  const auction = state().auction as `0x${string}`;
  const bond = need("BOND_ADDRESS");
  const op = getIssuerAccount();
  const wallet = getWalletClient();
  await waitForBlock(BigInt(state().endBlock!) + 1n);
  const cp = await send("checkpoint", () => wallet.writeContract({ address: auction, abi: auctionAbi, functionName: "checkpoint", account: op, chain: undefined, gas: 600_000n }));
  if (!cp.ok) throw new Error("checkpoint reverted");
  console.log(`final clearing price ${await publicClient.readContract({ address: auction, abi: auctionAbi, functionName: "clearingPrice" })} (floor ${FLOOR})`);
  const logs = await publicClient.getContractEvents({ address: auction, abi: auctionAbi, eventName: "BidSubmitted", fromBlock: BigInt(state().startBlock!) - 5n });
  const w = rivalWallet();
  const ours = (x: string) => x.toLowerCase() === w.account.address.toLowerCase();
  console.log(`bids that got in: ${logs.map((l) => `${l.args.id}(${ours(l.args.owner as string) ? "rival" : (l.args.owner as string)})`).join(", ")}`);
  for (const l of logs) {
    const id = l.args.id as bigint;
    const owner = l.args.owner as `0x${string}`;
    if (!ours(owner)) throw new Error(`bid ${id} belongs to ${owner}, which this stage does not settle`);
    await send(`exitBid ${id} (rival)`, () => w.client.writeContract({ address: auction, abi: auctionAbi, functionName: "exitBid", args: [id], account: w.account, chain: undefined, gas: 400_000n }));
    await send(`claimTokens ${id} (rival)`, () => w.client.writeContract({ address: auction, abi: auctionAbi, functionName: "claimTokens", args: [id], account: w.account, chain: undefined, gas: 1_000_000n })); // 600,000 ran out inside the token transfer (ERC20TransferFailed, 583,132 gas used)
  }
  await send("sweepCurrency", () => wallet.writeContract({ address: auction, abi: auctionAbi, functionName: "sweepCurrency", account: op, chain: undefined, gas: 400_000n }));
  await send("sweepUnsoldTokens", () => wallet.writeContract({ address: auction, abi: auctionAbi, functionName: "sweepUnsoldTokens", account: op, chain: undefined, gas: 1_500_000n }));
  const bal = (x: `0x${string}`) => publicClient.readContract({ address: bond, abi: bondErc20Abi, functionName: "balanceOf", args: [x] });
  console.log(`NGB (raw): rival ${await bal(w.account.address)}, seller ${await bal(op.address)}, auction ${await bal(auction)}`);
}

// ---------------------------------------------------------------------------------------------------------------
// The standing auction with the RevenueBackedHook: fill it close to the borrower's revenue limit, show one bid
// refused for going over it, and later show the same bid accepted once the box has earned more.
// ---------------------------------------------------------------------------------------------------------------

const limitOf = async () => {
  const hook = state().hook as `0x${string}`;
  const [committed, limit] = await Promise.all([
    publicClient.readContract({ address: hook, abi: hookAbi, functionName: "totalCommitted" }),
    publicClient.readContract({ address: hook, abi: hookAbi, functionName: "revenueLimit" }),
  ]);
  return { committed: committed as bigint, limit: limit as bigint };
};
const hb = (t: bigint) => `${(Number(t) / 1e8).toFixed(4)} HBAR`;

async function rivalBidAt(label: string, priceQ96: bigint, amount: bigint) {
  const w = rivalWallet();
  const auction = state().auction as `0x${string}`;
  return send(`rival: ${label}`, () =>
    w.client.writeContract({ address: auction, abi: auctionAbi, functionName: "submitBid", args: [priceQ96, amount, w.account.address, "0x"], value: amount * 10_000_000_000n, account: w.account, chain: undefined, gas: 700_000n }),
  );
}

async function standingFill() {
  await waitForBlock(BigInt(state().startBlock!) + 1n);
  const { a } = agents();
  let l = await limitOf();
  console.log(`revenue limit ${hb(l.limit)} (credited revenue x 1), committed ${hb(l.committed)} (${ist()})`);
  await attestMandate("rival", rivalWallet().account.address, 60_000_000n, 600_000_000n); // room for the rival to fill most of the limit
  const res: Record<string, Sent> = {};
  res.rival = await rivalBidAt("fill (3.5 HBAR at 2x floor)", FLOOR * 2n, 350_000_000n);
  res.lendera = await bidAs("a", "in-mandate bid (1.8 HBAR at 2x floor)", FLOOR * 2n, 180_000_000n);
  l = await limitOf();
  const room = l.limit > l.committed ? l.limit - l.committed : 0n;
  const over = room + 20_000_000n; // 0.2 HBAR more than the room left, still inside lenderb's own 1 HBAR exposure cap
  console.log(`after the fill: committed ${hb(l.committed)} of ${hb(l.limit)}, room ${hb(room)}; lenderb asks ${hb(over)}`);
  res.lenderbOver = await bidAs("b", `bid over the revenue limit (${hb(over)} at 2x floor)`, FLOOR * 2n, over);
  save({ overAmount: over.toString(), standingTxs: JSON.stringify(Object.fromEntries(Object.entries(res).map(([k, v]) => [k, { hash: v.hash, ok: v.ok, revert: v.revert }]))) });
  l = await limitOf();
  console.log(`committed ${hb(l.committed)} of ${hb(l.limit)} (read back)`);
}

/**
 * The fill's first try put the rival's 3.5 HBAR at 2x floor in first, which lifted the clearing price to 2x: lendera's 2x bid
 * was then refused by the auction (BidMustBeAboveClearingPrice) and lenderb, capped at 2x, is priced out. So lendera bids
 * above the clearing price (2.5x, inside her 3x cap), and makes the over-the-limit bid herself.
 */
async function standingFix() {
  const res: Record<string, Sent> = {};
  res.lendera = await bidAs("a", "in-mandate bid (1.8 HBAR at 2.5x floor)", (FLOOR * 5n) / 2n, 180_000_000n);
  const l = await limitOf();
  const room = l.limit > l.committed ? l.limit - l.committed : 0n;
  const over = room + 20_000_000n;
  console.log(`after the fill: committed ${hb(l.committed)} of ${hb(l.limit)}, room ${hb(room)}; lendera asks ${hb(over)} (inside her own cap)`);
  res.lenderaOver = await bidAs("a", `bid over the revenue limit (${hb(over)} at 2.5x floor)`, (FLOOR * 5n) / 2n, over);
  save({ overAmount: over.toString(), overBidder: "a", standingFixTxs: JSON.stringify(Object.fromEntries(Object.entries(res).map(([k, v]) => [k, { hash: v.hash, ok: v.ok, revert: v.revert }]))) });
  const after = await limitOf();
  console.log(`committed ${hb(after.committed)} of ${hb(after.limit)} (read back)`);
}

/** After the box has settled more paid calls: the same bid again. */
async function standingRetry() {
  const over = BigInt(state().overAmount!);
  const l = await limitOf();
  console.log(`revenue limit now ${hb(l.limit)}, committed ${hb(l.committed)}, room ${hb(l.limit > l.committed ? l.limit - l.committed : 0n)}; the same bid again: ${hb(over)} (${ist()})`);
  const who = (state().overBidder ?? "b") as "a" | "b";
  // RETRY_PRICE_TENTHS sets the price in tenths of the floor (30 = 3x): the first retry at 2.5x was refused by the auction
  // itself, because lendera's own earlier 2.5x bid had lifted the clearing price to 2.5x.
  const price = process.env.RETRY_PRICE_TENTHS ? (FLOOR * BigInt(process.env.RETRY_PRICE_TENTHS)) / 10n : who === "a" ? (FLOOR * 5n) / 2n : FLOOR * 2n;
  const r = await bidAs(who, `the same bid after the box earned more (${hb(over)})`, price, over);
  save({ standingRetry: JSON.stringify({ hash: r.hash, ok: r.ok, revert: r.revert }) });
  const after = await limitOf();
  console.log(`committed ${hb(after.committed)} of ${hb(after.limit)} (read back)`);
}

const stage = process.argv[2];
const table: Record<string, () => Promise<unknown>> = { prepare, plan, wait: waitReady, ready: async () => void (await ready()), open, bids, settle, revoke, window, settle2, restore, authorise: authoriseAuction, rival: rivalSetup, rivalbid: rivalBid, settlerival: settleRival, standingfill: standingFill, standingretry: standingRetry, standingfix: standingFix };
if (!table[stage]) {
  console.error(`Usage: npm run box:auction -- ${Object.keys(table).join("|")}`);
  process.exit(1);
}
void hederaPublicRaw;
table[stage]().catch((e) => {
  console.error(e);
  process.exit(1);
});
