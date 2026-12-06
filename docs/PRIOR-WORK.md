# Prior work and what is new

Box Bond is a Continuity entry. It extends NameGate, which I built for ETHOnline 2026 (4 to 13 Sept 2026) and which won Hedera's Tokenization of Anything prize there. This file separates what already existed, which should not count, from what I built during ETHGlobal Agentic Markets.

- **Before:** tag [`pre-agentic-markets`](https://github.com/altf4-games/namegate/tree/pre-agentic-markets) (commit `41de95f`, 11 Sept 2026).
- **After:** the [`main`](https://github.com/altf4-games/namegate/tree/main) branch (also kept as `agentic-markets`).
- **Every change:** [compare `pre-agentic-markets...main`](https://github.com/altf4-games/namegate/compare/pre-agentic-markets...main): 139 commits, 263 files, about 27,000 lines added and 500 removed.

## What existed before (does not count)

All of NameGate v1, described in [NAMEGATE-V1.md](NAMEGATE-V1.md):

- ENS subnames under `namegate.eth` on ENSv2 Sepolia carrying compliance records (`compliance.kyc`, `.jurisdiction`, `.accreditation-expiry`, `.lockup-until`), with Enhanced Access Control so only the KYC provider writes KYC.
- `ENSComplianceBeacon` (Sepolia) and `ENSComplianceMirror` (Hedera): a permissionless CCIP path that carries those records to Hedera, plus a k-of-n attestation path.
- The ATS bond on Hedera (Asset Tokenization Studio), gated by the mirror as an external control list.
- `CouponDistributor`, `IssuerPauseSwitch`, `HbarUsdPriceReader`.
- SDK-scheduled coupon payouts (`ScheduleCreateTransaction` from a serverless function).
- Privy organization wallet with a policy and a 2-of-3 key quorum; embedded wallets.
- The NameGate frontend at namegate.vercel.app, the Hardhat contract tests, and the unit and live tests under `ens/`, `hedera/`, `privy/` and `shared/`.
- Three upstream PRs to Hedera's `hedera-skills` and `hedera-harness`.

What I reuse unchanged during the window: the compliance beacon and mirror (to authorise agents, auctions and the seller from their ENS names), the ATS bond (as the asset sold in the auction), and the coupon distributor (as where the servicer pays coupons).

## What is new (built 3 to 6 Dec 2026)

Everything under `box/`, plus the CCA submodule and the Foundry setup.

| Area | New work | Where |
|---|---|---|
| TPM trust chain | EK certificate parsed and verified on chain against Nuvoton's P-256 root; credential activation binds a non-exportable receipt key to that EK (commit and reveal, seed revealed for public audit); TPM name and attributes recomputed on chain; one pledge per chip; RSA-signed revenue batches | `box/contracts/TpmTrust.sol`, `box/src/{ek,credential,challenger,trust}.ts`, `box/tools/tpm-*.sh` |
| Bond servicer | reserve-first waterfall, cash sweep on a missed coupon, arrears, coupons scheduled by the contract itself through HIP-1215 `scheduleCallWithPayer`, a separate fee vault, `kick()` for a stalled chain, sequence numbers on ticks | `box/contracts/BondServicer.sol`, `box/contracts/FeeVault.sol` |
| The box | x402 inference seller on the OptiPlex (llama.cpp, Qwen2.5 1.5B), receipts ledger, 60 s TPM-signed batches, price from the exchange-rate contract, HCS ledger and heartbeat, "offline since", settlement monitor, rescue discount when the reserve is short near a coupon, paid input bought from another x402 seller | `box/service/`, `box/src/presence.ts` |
| Uniswap CCA on Hedera | official CCA deployed unmodified on Hedera with native HBAR; auctions of the real NameGate bond | `lib/continuous-clearing-auction`, `box/src/auction.ts`, `box/scripts/32-bond-auction.ts` |
| Mandates on ENS | new `mandate.max-price` / `mandate.max-exposure` records written only by each agent's human; a new beacon and mirror pair to carry them (the v1 pair has fixed fields and could not) | `box/contracts/MandateBeacon.sol`, `box/contracts/MandateMirror.sol` |
| Validation hooks | mandate caps enforced inside the CCA's validation hook; then a limit on total commitments tied to chip-signed revenue | `box/contracts/MandateValidationHook.sol`, `box/contracts/RevenueBackedHook.sol` |
| Lender agents | facts gathered by code (payer funding graph, chip record, auction, mandate), decision by a model paid over x402, facts and decision on HCS before the bid, replay verifier in the CLI and the browser, systemd timers on the box | `box/agent/` |
| Identities | ERC-8004 registrations for the box and both lenders, cards on chain | `box/agent/agentCard.ts`, `box/scripts/60-register-erc8004.ts` |
| Dashboard | seven pages reading Hedera, Sepolia and the box live, bid simulation through the mirror node, decision replay in the browser, live Sourcify badges | `box/web/`, `box/dashboard/` |
| Tests | 249 Foundry tests, new Node unit tests (381 in the suite with NameGate's), 548 mutants in 42 mutation sets | `box/test/`, `box/tools/` |

Small changes outside `box/`: `foundry.toml`, `.gitmodules`, `package.json` scripts and dependencies, `.gitignore`, `tsconfig.json`. No v1 contract was edited or redeployed.

## Changelog

Each tag marks a point where every test passed and the feature ran live on testnet.

| Tag | What |
|---|---|
| `baseline-verified` | CCA pinned at v2.0.0 as a submodule, Foundry project, a test that Uniswap's factory fits Hedera's 24,576-byte limit |
| `trust-chain-verified` | TpmTrust on testnet: real EK cert verified, receipt key bound, chip pledged, signed batch settled; software cert, forged key and second pledge all revert |
| `coupon-chain-verified` | BondServicer and FeeVault: three self-scheduled ticks (paid, missed with sweep, rescue then paid with arrears) and NameGate's distributor paying a real holder |
| `coupon-chain-recovery-verified` | dry vault stalls the chain; `kick()` and tick sequence numbers; `settleArrears` live |
| `box-service-verified` | the OptiPlex selling inference over x402, receipts signed by the chip and credited to the servicer |
| `mandate-hook-verified` | mandates written by humans on ENS, carried over CCIP, enforced inside the CCA on the real bond: two bids accepted, two refused on chain |
| `lender-agents-verified` | lender agents deciding from facts with a model, logged on HCS before bidding, replayable |
| `dashboard-verified` | the public dashboard and the live four-coupon chain |
