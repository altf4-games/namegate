# Box Bond

A Dell OptiPlex under my desk sells AI inference for HBAR, pays a bond from what it earns, and proves with its TPM chip which machine is paying. Lender agents read its books and bid for the bond in Uniswap's Continuous Clearing Auction on Hedera. Each agent's human sets its limits on an ENS name, and Uniswap's own validation hook enforces them on chain.

- Live dashboard: [box-bond.vercel.app](https://box-bond.vercel.app). It reads Hedera testnet, Sepolia and the box itself in the browser, with no backend of mine in between.
- The box: [dane-profound-arguably.ngrok-free.app/info](https://dane-profound-arguably.ngrok-free.app/info), the real machine answering through a tunnel.
- The compliance layer underneath: [NameGate](https://namegate.vercel.app), my ETHOnline 2026 project, which won Hedera's Tokenization of Anything prize there ([its README](docs/NAMEGATE-V1.md)).
- Everything new since ETHOnline: [`pre-agentic-markets...main`](https://github.com/altf4-games/namegate/compare/pre-agentic-markets...main), 151 commits, 273 files changed. What existed before and what is new: [docs/PRIOR-WORK.md](docs/PRIOR-WORK.md). `npm run box:check-continuity` checks it against git and the Hedera mirror node instead of this prose: every contract and topic named here was created after the tag, the three NameGate v1 contracts existed at the tag, and nothing under `box/` did.

Built for ETHGlobal Agentic Markets (3 to 6 Dec 2026) as a Continuity entry. It runs on testnets only.

Contents: [prior work](docs/PRIOR-WORK.md) · [where this comes from](#where-this-comes-from) · [architecture](#how-it-works) · [what is verified](#what-is-verified-and-how) · [measured numbers](#measured-on-testnet) · [what the TPM proves](#what-the-tpm-proves-and-what-it-does-not) · [Uniswap](#uniswap-the-continuous-clearing-auction-on-hedera) · [Hedera services](#hedera-services-used) · [contracts](#contracts) · [tests](#tests-and-what-they-caught) · [known limitations](#known-limitations) · [roadmap](#roadmap)

In the dashboard, start with Chip (the trust chain and the refused attacks), Coupon (add `?bond=first` for the bond whose third coupon I missed on purpose), Mandates (bids the hook refused), Auction (the clearing price) and Agents (decisions you can replay in the browser).

---

## Where this comes from

NameGate v1 built the investor side of a compliant bond on Hedera: who may hold it (enforced from ENS names over CCIP) and a distributor that pays coupons. It never said where the coupon money comes from or who the borrower is. `CouponDistributor` paid out of a balance the issuer topped up by hand.

Box Bond adds the borrower side:

1. a machine that earns the coupon money by selling compute over x402,
2. a chip that proves which machine signed the revenue, and keeps one machine from being pledged to two bonds,
3. a contract that pays coupons from that revenue on a schedule it sets itself (HIP-1215), with no keeper,
4. a market that sets the price of the bond, and with fixed coupons its yield (Uniswap CCA), where lender agents bid for KYC'd humans whose limits live on ENS.

NameGate's compliance mirror still decides who may hold the bond. The agents, the auction contracts and the seller are all authorised from their own ENS names under `namegate.eth`.

---

## How it works

The money: the box earns, the chip signs, the contract pays.

```mermaid
flowchart LR
    B["Dell OptiPlex 7040<br/>x402 seller + Nuvoton TPM<br/>signs a batch each minute"]
    subgraph Hedera["Hedera testnet"]
        T["TpmTrust<br/>EK cert, one<br/>pledge per chip"]
        S["BondServicer<br/>reserve first,<br/>then operator"]
        HSS["Schedule Service<br/>HIP-1215<br/>(fees: FeeVault)"]
        D["CouponDistributor"]
    end
    B -->|"settleBatch"| T
    T -->|"signed revenue"| S
    B -->|"payTo"| S
    S <-->|"payCoupon(seq)"| HSS
    S -->|coupon| D
```

The market: humans set limits on ENS, agents bid, Uniswap's hook enforces both.

```mermaid
flowchart LR
    ENS["lendera.namegate.eth<br/>max-price, max-exposure<br/>(Sepolia, MandateBeacon)"]
    A["Lender agents<br/>facts in code,<br/>decision by a model"]
    subgraph Hedera["Hedera testnet"]
        M["MandateMirror"]
        CCA["Uniswap CCA<br/>(unmodified)"]
        H["RevenueBackedHook<br/>caps + revenue limit"]
        S["BondServicer"]
        HCS["HCS topic per agent"]
    end
    ENS -->|CCIP| M
    M --> H
    A -->|"1. facts, decision"| HCS
    A -->|"2. submitBid"| CCA
    CCA -->|"validate()"| H
    S -->|totalCredited| H
```

### The box sells inference

`POST /v1/complete` answers 402 with an x402 `exact` quote in HBAR, priced at 0.05 US cents through Hedera's exchange-rate system contract (`0x168`). The `payTo` is the bond servicer's own account, so the money never touches the operator. Every paid call becomes a receipt in an append-only ledger and a message on an HCS topic.

### The chip signs the revenue

Every 60 s the box batches new receipts into a Merkle root, the TPM signs it with an RSA-2048 key that cannot leave the chip, and `BondServicer.settleBatch` checks the signature through `TpmTrust` (OpenZeppelin RSA over modexp). Only revenue in a signed batch is credited. The reserve for the next coupon fills first, and only the excess is owed to the operator.

### The contract pays its own coupons

`BondServicer` schedules a call to itself through the Schedule Service (HIP-1215 `scheduleCallWithPayer`). Each tick pays the coupon into NameGate's distributor and schedules the next one. A tick never reverts on a short reserve, because a reverting scheduled call ends the chain for good: it pays what it has, records arrears and switches to a cash sweep (all revenue to the lenders) until they are cleared. A separate `FeeVault` pays the scheduling fees, so the servicer's balance only ever moves by money its books know about.

### A market sets the price

The bond is sold in Uniswap's Continuous Clearing Auction, deployed unmodified on Hedera with native HBAR. Lender agents bid, and the clearing price is what lenders pay for a bond whose coupons are fixed, so it sets the yield. The coupon amount itself is not derived from the auction: I set it when I deployed the servicer. Every bid passes through my validation hook, which refuses it if it breaks the agent's mandate (max price, max total exposure) or if the auction's total commitments would exceed a multiple of the revenue the chip has signed.

### Humans set the limits on ENS

Each agent has a subname (`lendera.namegate.eth`) owned by the agent's address. Only its human can write `mandate.max-price` and `mandate.max-exposure` (ENSv2 Enhanced Access Control; the issuer's write is refused with `EACUnauthorizedAccountRoles`). `MandateBeacon` reads those records on chain and sends them over CCIP to `MandateMirror` on Hedera, which the hook reads.

### The agents decide in public

Each lender agent runs on a timer. Code gathers raw facts and nothing else: the box's signed batches, every payer's funding history from the mirror node, the chip's trust record, the auction state and the agent's mandate. A model gets the facts and returns trust judgements per payer, a max price and a size, or an abstention. Facts, prompt hash, model id and decision reach HCS consensus before the bid is sent; the outcome follows. Anyone can replay a cycle from the mirror node with `npm run box:verify -- a`, and the dashboard re-runs the same checks in the browser.

---

## What is verified, and how

Every claim below comes from a real execution on testnet, read back from chain state or the mirror node. Each one is marked Verified (run live and read back), Read from source (true by the code, not separately exercised live) or Open (not done or not proven).

| Claim | Status | Evidence |
|---|---|---|
| The EK certificate is checked on chain against Nuvoton's root (P-256) | Verified | `TpmTrust.verifyEk`, 648,327 gas; a software cert reverts `BadCertSignature` / `UntrustedRoot` |
| A real copied EK cert does not let a software key in | Verified (the software-TPM run was off chain) | credential activation: the challenge is encrypted to the EK from the verified cert and bound to the receipt key's TPM name; a libtpms software TPM could not activate it, the real chip could |
| The receipt key cannot leave the chip | Verified, given an honest challenger (see limitations) | the contract recomputes the TPM name from the public area and requires `fixedTPM`, `fixedParent`, `sensitiveDataOrigin`, `sign`; a key with forged attributes cannot bind or pledge |
| One chip backs one live bond, however many keys it mints | Verified | pledges are keyed by EK hash; within a registry a second pledge and a second key from the same chip revert `AlreadyPledged`. A new registry names its predecessor and refuses the chip (`PledgedEarlier`) until that bond is paid off: the first bond matured, then the same chip was pledged to the second |
| The challenge is publicly auditable | Verified | the challenger reveals its seed after the secret is public; the dashboard rebuilds the posted credential byte for byte from chain data and reads "matches" |
| Only chip-signed revenue is credited | Verified | `settleBatch` checks the RSA signature; unattested cash stays in `unaccounted()` |
| Coupons pay on their own schedule | Verified | First bond: 4 coupons of 1.0 HBAR, 30 min apart, started 17:51 IST on 4 Dec: ticks 1 and 2 paid in full on the scheduled second, tick 3 missed on purpose (paid 0, arrears 1.0 HBAR, sweep on, chain kept going), tick 4 paid 0.934 of 2.0 due; `settleArrears()` then cleared the rest. 4.0 HBAR reached the distributor in all |
| The second bond's coupon chain runs | Verified so far | 14 coupons of 0.25 HBAR, 8 h apart, started 11:55 IST on 5 Dec. Coupon 1 (12:55 IST) paid 22,627,959 of 25,000,000 tinybar because the reserve was short: arrears 2,372,041, cash sweep on, chain kept going. Coupon 2 (20:55:45 IST) was due 27,372,041 (coupon plus arrears) and paid it in full, shortfall 0, sweep off. Coupons 3 (04:55:43 IST on 6 Dec) and 4 (12:55:42 IST) each paid 25,000,000 of 25,000,000 tinybar, shortfall 0. At 13:10:45 IST on 6 Dec I put 2.5 HBAR into the reserve with `topUpReserve()` (tx `0x19341fe0…229e837`), enough for the ten coupons left, so paid calls to the box no longer decide whether those coupons are covered. That money is the issuer's guarantee, counted apart from revenue (`totalToppedUp` 250,000,000 tinybar, `ToppedUp` event). Coupon 5 (20:55:41 IST) paid 25,000,000 of 25,000,000 tinybar, shortfall 0, and scheduled coupon 6 for 04:55:40 IST on 7 Dec. Read from the contract's events and state |
| A stalled chain can be restarted, and a stale tick cannot pay twice | Verified | a vault with 2 HBAR made the tick fail `INSUFFICIENT_PAYER_BALANCE`; `kick()` after 120 s replaced the chain; ticks carry a sequence number |
| The scheduler's fees never touch the servicer's balance | Verified | servicer balance unchanged through every tick; the vault fell by exactly the fees |
| NameGate's distributor paid a real compliant holder from servicer money | Verified | coupon 8, 41,095,890 tinybar to investor A (pooled balance, so the specific tinybars are not traceable) |
| The hook refuses a bid over the human's price cap | Verified | `PriceAboveMandate`, tx `0xdb75c9ba…d5543` |
| The hook refuses a bid over the human's exposure cap | Verified | `ExposureAboveMandate(350000000, 300000000)`, tx `0x71db932a…44396` |
| The hook refuses bids the chip's revenue cannot back | Verified | `AboveRevenueLimit(578259908, 558259908)`, tx `0xc1987e30…aabab8`; after 24 more paid calls the limit rose from 5.5826 to 5.8357 HBAR and a bid of the same size was accepted (tx `0xd12a75c1…bc18a`; at a higher price, because the clearing price had moved, so the two bids are not identical) |
| The issuer cannot write a mandate | Verified, with a limit | the issuer's write reverts `EACUnauthorizedAccountRoles`; but the issuer still holds the resolver's admin roles and could re-grant itself the key. I ran that: it works, and it is a visible on-chain action |
| A lowered cap takes about 19 minutes to bind | Verified | CCIP delivery measured at 1,153 s and 1,157 s; a bid at the old cap 40 s after the change was accepted, the same bid after delivery was refused |
| A bidder revoked between bid and claim cannot claim until re-authorised | Verified | `ERC20TransferFailed`, tokens stay in the auction; claim works after re-authorisation |
| Agents decide from facts, not rules in code | Verified | no thresholds in the facts code (a lint test enforces it); facts and decision on HCS before the bid; `box:verify` replays 8 checks per cycle and all logged cycles pass |
| The agents discount revenue from wallets I funded | Open, partly | the funding facts reach the model and mostly shape its answer (lenderb abstains and names the issuer-linked payers), but the model is a weak judge: it mislabelled payers and bid at its cap whatever it concluded |
| A model's own over-cap ask refused by the hook | Open | I tried with the mandate hidden from the model; no model asked above its cap. The hook's refusals above are from scripted bids |
| The box earns from anyone but me | Open | every payer so far is me or a wallet I funded |
| The revenue is real demand | Open | the TPM proves which chip signed, not who paid or why (see below) |
| Which software ran on the box | Open | needs a PCR quote; not built |
| The chip sits in this OptiPlex | Open | the chain proves a Nuvoton chip with this EK; not which case it is in |
| Coupon money left in the reserve after the last coupon can be released | Open (a bug) | it cannot: nothing moves the reserve after maturity except `settleArrears`, and revenue still refills it toward the coupon amount. The matured first bond holds 109,385,009 tinybar (1.09 HBAR) that no one can withdraw. Recorded in `test_reserveLeftAfterTheLastCouponCannotBeReleasedByAnyone` |
| Hook only runs on `submitBid` | Read from source | exit, claim and sweep never call it (`ContinuousClearingAuction.sol:359`) |

---

## Measured on testnet

| What | Number |
|---|---|
| EK certificate verified on chain (P-256 via `P256.verifySolidity`) | 648,327 gas (990-byte certificate) |
| Receipt-key binding (reveal) | 252,675 gas |
| Pledge | 98,884 gas |
| Signed batch settled (RSA-2048 via modexp) | about 85,000 gas in `TpmTrust`; 110,353 to 161,653 in `BondServicer.settleBatch` |
| TPM time per signature | 1.3 s (persistent primary); activate credential about 2.5 s |
| Paid call to reserve credit | 15 s and 66 s (two samples; set by the 60 s batch interval) |
| Cost of one rescheduling coupon tick | about 2.5 to 2.7 HBAR, paid by the vault |
| CCIP, ENS mandate to Hedera mirror | 1,153 s and 1,157 s |
| CCA bid on Hedera | 383,621 gas without a hook; 346,308 to 431,773 with the mandate hook |
| Bid refused by the hook | 168,166 to 206,591 gas |
| CCA factory deploy / auction create | 5,239,881 / about 3,854,000 gas |
| Paid calls served by the box | 616 receipts on the first bond by 21:00 IST on 4 Dec; 126 on the second by 21:45 IST on 6 Dec |
| Coupons paid | first bond 4 of 4 (two on time and in full); second bond 5 of 14 so far (the last 9 are covered by a guarantee top-up, see above) |

---

## What the TPM proves, and what it does not

The chip proves that each revenue batch was signed by one specific Nuvoton TPM, the one whose endorsement certificate chains to Nuvoton's root, and that the signing key cannot be copied out of it. It also stops one machine from backing two bonds at once: a second bond for the same chip is refused until the first is paid off. That holds for registries that name their predecessor; nothing stops someone deploying a standalone registry, so a lender has to choose which registry it trusts.

It does not prove the payers are real. The box signs whatever its own software receives, so if I pay my own box from wallets I funded, the chip attests that too. I did exactly that on purpose: a 27-payment wash burst from wallets funded by my issuer account, by an intermediary I funded, and by an unrelated account. The chip signed all of it.

The defence is the lenders. Each agent reads every payer's funding history from the mirror node (who funded the account, who funded the funder, transfers back toward the borrower) and the model weighs it. Today that defence is weak: the model often marks payers correctly but does not always act on it. The facts are on HCS, so anyone can check what the agent saw against what it did. Wallets funded off chain, for example through an exchange, would show no link at all.

---

## Uniswap: the Continuous Clearing Auction on Hedera

Uniswap is not deployed on Hedera. I deployed the CCA factory myself and ran every auction through it.

- The factory at [`0x0fcbbe9a…cfcede`](https://hashscan.io/testnet/contract/0x0fcbbe9a054c87c571664db26e488f3f78cfcede) is Uniswap's code, built from master `ce78b4d` on 3 Dec. Its `src/` is identical to the audited v2.0.0 tag (`e3d43166`, pinned here as the submodule `lib/continuous-clearing-auction`), and the deployed bytecode matches Uniswap's canonical v2.1.0 factory (`0x00000000…1963f8`, 24,214 bytes) except for three 20-byte slots holding the protocol fee controller address. The 90-byte gap to a v2.0.0 build is the v2.1.0 dependency bump. It is verified on Sourcify (creation and runtime), which is what HashScan reads, so anyone can check the bytecode against the source. The standing auction [`0x901f4748…65a212`](https://hashscan.io/testnet/contract/0x901f4748815dd5ea1efa824b31a2ba4e5c65a212) is verified too (runtime; the factory created it).
- When I deployed it. I deployed the factory at 19:51 IST on 3 Dec, 2 h 38 min before the event window opened at 22:30 IST, as a smoke test of Uniswap's unmodified code. `npm run box:check-continuity` lists it as an early creation instead of hiding it.
- Where the guardrail lives. The CCA calls the hook on every bid at `ContinuousClearingAuction.sol:359` (`VALIDATION_HOOK.handleValidate`, which calls `validate` in `ValidationHookLib.sol:24` and reverts the bid if the hook reverts). My hook gets the bid's max price and amount there and enforces:
  - the agent's price cap: [`RevenueBackedHook.sol:118`](box/contracts/RevenueBackedHook.sol#L118),
  - the agent's total exposure cap: [`:121`](box/contracts/RevenueBackedHook.sol#L121),
  - the revenue limit, everything committed in the auction against `revenueMultipleBps / 10,000 × BondServicer.totalCredited()`: [`:125`](box/contracts/RevenueBackedHook.sol#L125), read live at each bid,
  - only the bound auction may call it: [`:110`](box/contracts/RevenueBackedHook.sol#L110).
  The earlier hook without the revenue limit is [`MandateValidationHook.sol:94`](box/contracts/MandateValidationHook.sol#L94).
- Why the CCA and not a fixed rate. Without the auction the issuer picks the rate and the agents only say yes or no. With it, each agent's max price is its own judgement of the box's books, and the uniform clearing price is the market's. Bids spread over blocks, so there is no gas race for agents to lose. In my auctions of the real bond the clearing price ended between 1.738× and 3× floor.
- Prior art. Captable (ETHOnline 2026) deployed the CCA unmodified on Hedera with a compliance hook first. What I add is a hook whose limits come from a human's ENS record and from chip-signed revenue.
- What is missing. No v4 pool after the auction, because Uniswap v4 is not on Hedera; the liquidity-launch half of the CCA is absent. Uniswap's protocol fee controller is not on Hedera either; my auctions charge no protocol fee.
- An issue I found in Uniswap's tooling. `Uniswap/uniswap-ai` still points its CCA deployer plugin at the v1.1.0 factory and the old `initializeDistribution` interface, and says the factory transfers the tokens, which no version does. The repository only accepts pull requests from collaborators, so it is written up as an issue in [FEEDBACK.md](FEEDBACK.md#elsewhere-in-uniswaps-repos), not filed.
- Eligibility. That a self-deployed CCA on Hedera counts for "Build with Uniswap" is my reading; I have not seen a Uniswap ruling on it.

The full porting report, with the decimal mismatch, gas numbers and everything that tripped me, is in [FEEDBACK.md](FEEDBACK.md).

---

## Hedera services used

None of these were in NameGate v1, except the Schedule Service through the SDK (v1 scheduled a transaction from a server; here the contract schedules itself).

| Service | How |
|---|---|
| HIP-1215 contract-scheduled calls (`0x16b`) | `BondServicer` schedules each coupon tick with `scheduleCallWithPayer`; `FeeVault` signs with `authorizeSchedule` inside the same call and from inside each tick |
| x402 `exact` on Hedera (Blocky402 facilitator) | the box sells inference for HBAR; the treasury buys inference from another seller (Rhizo) in testnet USDC; the lender agents pay for their model calls the same way |
| HCS | the box's revenue/cost ledger and heartbeat (topic `0.0.11740991` for the second bond, `0.0.11724077` for the first); one decision topic per lender agent |
| Exchange-rate system contract (`0x168`) | prices a call in US cents |
| Mirror node REST | underwriting facts, bid simulation from the dashboard (`contracts/call`), presence ("offline since"), replay of agent decisions |
| HTS | testnet USDC for paid inputs |
| ERC-8004 IdentityRegistry | the box (id 251) and both lenders (250, 249) registered, with cards stored on chain |

---

## Contracts

All mine are verified on Sourcify, the source HashScan reads. The dashboard shows each badge live.

| Contract | Chain | Address |
|---|---|---|
| TpmTrust, second bond (names the first as predecessor) | Hedera testnet | [`0x5794703aa6004f23cf86ff89004b0d73bc16896d`](https://hashscan.io/testnet/contract/0x5794703aa6004f23cf86ff89004b0d73bc16896d) |
| BondServicer, second bond (live) | Hedera testnet | [`0xc88400a0b4b93f885b5b679be10c7e0baed00dc4`](https://hashscan.io/testnet/contract/0xc88400a0b4b93f885b5b679be10c7e0baed00dc4) |
| FeeVault, second bond | Hedera testnet | [`0x40a3755abaf628aa6a024d830fa138074fc48082`](https://hashscan.io/testnet/contract/0x40a3755abaf628aa6a024d830fa138074fc48082) |
| RevenueBackedHook, second auction | Hedera testnet | [`0xa3eab37886eed962e4a354777662c2e4307237e0`](https://hashscan.io/testnet/contract/0xa3eab37886eed962e4a354777662c2e4307237e0) |
| TpmTrust, first bond (matured) | Hedera testnet | [`0x52fac6f5cff99321e62156c7242dee60f1e90297`](https://hashscan.io/testnet/contract/0x52fac6f5cff99321e62156c7242dee60f1e90297) |
| BondServicer, first bond (matured) | Hedera testnet | [`0x1349632fef7db1070061e5d76c3d2bcff52ecef6`](https://hashscan.io/testnet/contract/0x1349632fef7db1070061e5d76c3d2bcff52ecef6) |
| FeeVault, first bond | Hedera testnet | [`0xf582414b85430cc37d14ee4c07c81bc9afb4c597`](https://hashscan.io/testnet/contract/0xf582414b85430cc37d14ee4c07c81bc9afb4c597) |
| RevenueBackedHook, first standing auction | Hedera testnet | [`0xecdf594c84548e3056d393b3ae035568715f99c5`](https://hashscan.io/testnet/contract/0xecdf594c84548e3056d393b3ae035568715f99c5) |
| MandateValidationHook | Hedera testnet | [`0xbb1ffd58d4c4a464757e93084cf31ad0238e30f3`](https://hashscan.io/testnet/contract/0xbb1ffd58d4c4a464757e93084cf31ad0238e30f3) |
| MandateMirror | Hedera testnet | [`0x8c7040cf43dc54f99885014bed3dc6e792adea4a`](https://hashscan.io/testnet/contract/0x8c7040cf43dc54f99885014bed3dc6e792adea4a) |
| MandateBeacon | Sepolia | [`0x89bcc0c96ddbde895f5368022cf79bd5767eac89`](https://sepolia.etherscan.io/address/0x89bcc0c96ddbde895f5368022cf79bd5767eac89) |
| CCA factory (Uniswap's code) | Hedera testnet | [`0x0fcbbe9a054c87c571664db26e488f3f78cfcede`](https://hashscan.io/testnet/contract/0x0fcbbe9a054c87c571664db26e488f3f78cfcede) |
| Second auction (against the second bond; open past judging) | Hedera testnet | [`0x9e3b7684b27a780f7e71421123a6c9656c052b97`](https://hashscan.io/testnet/contract/0x9e3b7684b27a780f7e71421123a6c9656c052b97) |
| First standing auction (against the first bond) | Hedera testnet | [`0x901f4748815dd5ea1efa824b31a2ba4e5c65a212`](https://hashscan.io/testnet/contract/0x901f4748815dd5ea1efa824b31a2ba4e5c65a212) |

From NameGate v1, still in use: the compliance beacon on Sepolia [`0x8eac05…594d63`](https://sepolia.etherscan.io/address/0x8eac059e7d80f5635094f5c3313e4361d2594d63), the compliance mirror [`0x0c6d0b…4e201c4`](https://hashscan.io/testnet/contract/0x0c6d0baefea27abac132900cf6ce93db44e201c4), the coupon distributor [`0xb4df64…39df39`](https://hashscan.io/testnet/contract/0xb4df646f3078e8f10a043e032cbe04cfa839df39), and the ATS bond [`0xA63036…5e9446`](https://hashscan.io/testnet/contract/0xA63036a8D19b2Cb75D0358e4970cA807585e9446) (deployed through Hedera's Asset Tokenization Studio).

---

## Tests, and what they caught

- 270 Foundry tests across 12 suites (servicer unit, invariant and integration; vault; TpmTrust; mandate beacon, mirror and hook; revenue hook; both hooks inside the real CCA; the factory size check).
- 453 Node unit tests (NameGate's included) for the box service, receipts, batching, pricing, presence, the lender agent's facts, decision parsing and replay verifier, and the dashboard's data models.
- 667 mutants in 47 mutation sets (`box/tools/mutate.py`) on every money and trust check: break one check, the suite must go red. Every run I recorded ended with all mutants killed.
- Live runs on testnet for every claim in the table above, each with a script in `box/scripts`.

A few of the bugs the live runs caught, each now a regression test:

- A contract cannot pay its own scheduling fees. In my first servicer design the contract was its own payer. A scheduled call holds gas × price off the payer while it runs and refunds the rest afterwards, so the contract could not tell a fee from a deposit, and a live rescue deposit credited nothing. Fixed by moving fees to a separate `FeeVault`.
- A dry vault ended the chain forever. With 2 HBAR in the vault the scheduled tick failed `INSUFFICIENT_PAYER_BALANCE` and the servicer never found out. Added `kick()` after 120 s overdue and sequence numbers on ticks.
- The box's own account ran dry and revenue queued silently. 110 paid receipts waited while every batch failed on gas. Now `/health`, the heartbeat and the dashboard show the backlog, the last error and the submitting account's balance, and the service warns below 3 HBAR.
- The lender's facts outgrew an HCS message. At 617 receipts the facts record was 113,523 bytes against a 19,000-byte limit; every cycle would have failed. Now summarised to about 12 KB, with an agreement check over all receipts.
- An auction schedule of 70 blocks did not sum to 1e7. The CCA's `InvalidStepDataMps` caught it on chain; my 40-block test divided evenly and did not. Added `evenSteps`.
- My first responder run revealed a 110-byte "secret". The TPM tool printed a line to stdout that ended up in the output. The contract rejected it (`BadCommit`).
- The service started before the network after a power cut. HCS publishing gave up for good. Start-up now retries.

Run them: `npm run verify` (unit, Hardhat and Foundry), or `npm run test:box` for Foundry alone.

---

## Run it yourself

The live pieces need no setup: open the dashboard, or ask the box for a quote:

```bash
curl -s https://dane-profound-arguably.ngrok-free.app/info
```

Replay a lender agent's last decisions from the mirror node (no keys needed):

```bash
npm install && npm run box:verify -- a
```

Contracts:

```bash
git submodule update --init --recursive && forge build && npm run test:box
```

The box service, the lender agents and the TPM scripts need a TPM 2.0 machine with `tpm2-tools`, Hedera testnet accounts and a `.env`; the scripts in `box/scripts` are numbered in the order I ran them.

---

## Known limitations

- All revenue so far is mine. Every payer is my own account or a wallet I funded. The lenders were also funded from accounts linked to the borrower: 2 USDC each from the box treasury, and 2 HBAR from lenderb to lendera. Both links are visible on the mirror node.
- Both lender agents run on the box itself, on systemd timers. An independent lender would run elsewhere.
- The model is a weak judge. It sees the right facts and often ignores them at bid time.
- Uniswap is not on Hedera. I deployed the CCA myself and there is no v4 pool after the auction. Whether a self-deployed CCA counts for "Build with Uniswap" is my reading, not a ruling.
- The challenger is a script, not an agent. For the second bond lendera's own wallet posted the challenge (`box/scripts/46-lender-challenge.ts`) and the audit rebuilt it from chain data, but the model never decided to challenge. A pledged chip cannot be re-bound inside a registry, so each registry's challenge is one-shot. The first bond's challenge was posted by a separate wallet of mine.
- The humans are throwaway keys, not KYC'd people. The auction contracts and the seller are venues the issuer authorised.
- The issuer still holds the resolver's admin roles. It could re-grant itself a mandate key. That is visible on chain but not prevented.
- A lowered cap binds only after CCIP delivers it, about 19 minutes. A faster attestation path exists in the mirror and is more centralised.
- Backer pricing is cut. x402 issues the 402 quote before the payer is known, so a per-payer price would need a change to the protocol flow.
- "Machine-serviced debt", not a machine issuer. The bond keeps its human issuer; the machine is the servicer whose cash flow pays it.
- The challenger is trusted. `TpmTrust` publishes the credential and never parses it, so it cannot tell a real MakeCredential from random bytes. Whoever challenges chooses which key gets bound, and the last reveal before the pledge wins. A stranger who has copied the chip's public EK certificate can bind their own key and pledge the chip's single slot to a bond of theirs first. The seed audit exposes a fake challenge afterwards, but nothing undoes it. Two tests record this (`test_aStrangerCanBindAnyKeyToAVerifiedChipWithAMadeUpCredential`, `test_aLaterRevealReplacesTheBoundKeyUntilTheChipIsPledged`). The live runs used honest challengers; a lender decides which challenger it trusts.
- Reserve money is stranded at maturity. After the last coupon nothing can release the reserve to anyone, and new revenue still fills it toward the coupon amount. The first bond holds 1.09 HBAR this way. The deployed contracts are immutable; the next version needs a release to the operator once the bond is paid off.
- The issuer sets the coupon amount at deploy and can change it later with `setCouponDue`. Nothing ties it to the auction, so lenders rely on the issuer leaving it alone.
- Anyone can start a stopped chain with `kick()` before the issuer calls `start()`, which only changes the first tick from the issuer's chosen delay to one period.
- The box serves one paid call at a time and has no rate limit, so a flood of requests can make real buyers see 503.
- Eligibility records lapse after 24 hours. The compliance mirror drops a record that old, which makes an agent or the auction ineligible and makes `issue` to the seller revert. Republishing is permissionless but crosses CCIP in about 19 minutes; `box:refresh-compliance` does it: a systemd timer on the box runs it every 30 minutes with its own funded key and republishes a record once it is 16 hours old. I checked it end to end on 5 Dec: a forced republish of lender B's record left Sepolia at 15:16 IST and reached the Hedera mirror about 20 minutes later.
- Testnet only. The coupon periods are minutes to hours, not months, so a whole bond fits in a demo.

---

## Roadmap

- Lender agents on separate machines with their own funding, and a lender agent that posts the TPM challenge itself.
- A PCR quote with each batch, so a lender can see which software booted.
- Revenue from other teams' agents through x402 directories.
- A per-payer price once x402 can carry a holder claim in the quote.

---

## Use of AI

I used AI tools while building Box Bond: to research the Hedera scheduling, Uniswap CCA and TPM paths, to draft documentation, to help with contract structure, to write unit tests and to help with the frontend.

## License

Apache-2.0, as NameGate v1.
