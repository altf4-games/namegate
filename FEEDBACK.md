# Uniswap developer feedback: porting the Continuous Clearing Auction to Hedera

I ran Uniswap's Continuous Clearing Auction (CCA) on Hedera testnet for Box Bond, a bond serviced by a machine and sold to lender agents. Uniswap is not deployed on Hedera, so I deployed the factory myself and ran every auction through it: test-token runs, several auctions of a real compliance-gated bond (issued with Hedera's Asset Tokenization Studio), and a standing auction that stays open past judging. Everything here comes from those runs. I did not modify Uniswap's code.

Repository: [`Uniswap/continuous-clearing-auction`](https://github.com/Uniswap/continuous-clearing-auction), pinned here at v2.0.0 (`e3d43166`) as `lib/continuous-clearing-auction`. The factory I deployed was built from master `ce78b4d`, which is the v2.1.0 release plus three docs and CI commits (no `src/` change); see below.

## What worked without changes

- **The factory fits.** Hedera rejects runtime code over 24,576 bytes. The factory is 24,214 bytes (built from master `ce78b4d`, whose `src/` is the same as v2.0.0 and v2.1.0), 362 bytes under. A Foundry test (`box/test/CcaFactorySize.t.sol`) fails if a future build crosses the limit.
- **The ArbSys probe needs no patch.** `BlockNumberish` checks for code at `0x64` before calling it. Hedera has none there, so it falls back to `block.number`, which works.
- **Native currency works.** With `currency = address(0)` the auction takes HBAR as `msg.value` and skips Permit2 (which exists on Hedera testnet but not mainnet).
- **The whole lifecycle ran:** create, bids, checkpoints, outbid and partial fills, `exitBid`, `exitPartiallyFilledBid`, `claimTokens`, `sweepCurrency`, `sweepUnsoldTokens`, a failed graduation that refunded exactly, and price discovery with competing bidders (from the floor up to 4× floor in a six-bidder test).
- **The validation hook is the right extension point.** `validate(maxPrice, amount, owner, sender, hookData)` already carries the two numbers an investment mandate limits. My hook enforces a human's caps from an ENS record and a limit tied to chip-signed revenue, inside Uniswap's contract instead of the agent's own code. Its refusals come back as `ValidationHookCallFailed` wrapping my error, which I could decode from the mirror node.

## What tripped me

1. **Tinybars inside contracts, weibars outside.** Inside the EVM, Hedera's `msg.value` and balances are in tinybars (8 decimals). The JSON-RPC relay shows weibars (18 decimals), so a client sends `value: 5 ether` to pay 5 HBAR and the auction sees `500000000`. The auction's amounts and prices are therefore in tinybars per raw token unit. Any CCA tooling that assumes 18-decimal native currency (price display, the `amount == msg.value` check written client side, bid simulations) is off by 10¹⁰ on Hedera. The mirror node's `contracts/call` simulation takes `value` in tinybars too; in weibars it fails with `INSUFFICIENT_PAYER_BALANCE`.
2. **Q96 prices round down.** A floor of 10,000,000 tinybar per token reads back as 9,999,999 after a plain conversion from Q96. A language model I gave raw Q96 prices to copied one as its bid (3.17e29). I now convert to tinybar per whole token, rounded to nearest, before anything sees them.
3. **A bid at the clearing price is refused** (`BidMustBeAboveClearingPrice`). The check comes after the validation hook, so a bid can pass my mandate check and still fail. In a busy auction the clearing price moves between blocks, so an agent has to read it and bid above it. A lens that returns "the price a new bid must beat" would help bidding agents.
4. **Partial-fill exits need checkpoint hints that only events carry.** `exitPartiallyFilledBid` needs `lastFullyFilledCheckpointBlock` and `outbidBlock`. I found them by reading the `CheckpointUpdated` history from the mirror node. My first settle script handled only fully filled bids and failed on a bid whose max price equalled the final clearing price (`CannotExitBid`). A view helper that returns the hints for a bid id would remove that trap.
5. **`claimTokens` hides the token's reason.** When the bond's compliance check refused a transfer (`AccountIsBlocked`, because I had revoked the winner between bid and claim), the claim reverted with only `ERC20TransferFailed()`. The tokens stay in the auction until the owner is eligible again. Bubbling up the token's revert data would tell a bidder why.
6. **The schedule must sum to exactly 1e7 mps.** A 70-block schedule summed to 9,999,990 and `create` reverted `InvalidStepDataMps(9999990, 10000000)`. My Foundry test had used 40 blocks, which divides evenly. A helper in the repo that builds an even schedule for N blocks, or a note on it, would save a re-plan (it cost me about 35 minutes and a new ENS name for the new auction address).
7. **The nested `v4-core` submodule stays empty** after `git submodule update --init --depth 1`, also on the v2.0.0 tag, and the build fails with `Source "lib/liquidity-launcher/lib/v4-core/..." not found`. Running `git -C lib/liquidity-launcher submodule update --init --depth 1 lib/v4-core` fixes it. One line in the build section of the README would cover it.
8. **No protocol fee controller on Hedera.** Uniswap's `ProtocolFeeController` is not deployed there. In my first test runs I deployed a zero-fee stand-in; the bond auctions charge no protocol fee. Anyone porting to a chain without the controller has to make the same decision.
9. **Only the recipients may sweep.** `sweepCurrency` is limited to `fundsRecipient` and `sweepUnsoldTokens` to `tokensRecipient` (`NotAuthorized(recipient, caller)`). Correct, but easy to trip when the script's operator is not the recipient. My first sweep did.
10. **Claim gas on a compliance token is much higher.** `claimTokens` used about 50,000 gas with a plain test token and 249,951 to 608,411 with the ATS bond, whose transfer runs its compliance checks. A 600,000 gas limit once ran out inside the token transfer. Bidders on a regulated asset need a much larger limit than the plain-token numbers suggest.

## Verifying the factory's source

I verified the factory and the standing auction on Sourcify, which HashScan reads. Two notes for anyone doing the same:

- The factory is built with via-IR. Forge's `--show-standard-json-input` produced a 48-source input that Sourcify rejected (`extra_file_input_bug`); the real compiler job had 95 sources. Submitting the exact job input from `forge build --build-info` matched, creation and runtime.
- The bytecode depends on the dependency checkout, not only on `src/`. Master `ce78b4d` and v2.0.0 have identical `src/` (empty `git diff -- src`), yet building the pinned v2.0.0 submodule gives 24,124 bytes against 24,214 from the `ce78b4d` clone. The gap is the v2.1.0 release, which differs from v2.0.0 only by a `blocknumberish` dependency bump (the README says it fixes Arbitrum and Orbit chains). I checked on 5 Dec 2026 by reading runtime code from public RPCs: Uniswap's canonical v2.1.0 factory (`0x000000001F26a0044BaA66024e7b6599c61963F8`, 24,214 bytes on Mainnet, Unichain, Base, Arbitrum, Sepolia, Base Sepolia and Unichain Sepolia) and my Hedera factory differ in exactly three 20-byte slots, which hold the protocol fee controller address (zero in the canonical deployment, my zero-fee stand-in in mine). So the deployed factory is Uniswap's v2.1.0 factory with a different fee controller, not v2.0.0. The tags do reproduce their releases; my first build was just from master, not from a tag.

## Gas on Hedera testnet

| Call | Gas |
|---|---|
| Deploy the factory | 5,239,881 |
| `factory.create` (auction) | 3,853,682 to 3,854,306 |
| `submitBid`, no hook | 336,127 to 383,693 |
| `submitBid` through my mandate hook, accepted | 346,308 to 431,773 |
| `submitBid` refused by the hook | 168,166 to 206,591 |
| `checkpoint` | 140,587 |
| `exitBid` | 64,537 to 121,281 |
| `exitPartiallyFilledBid` | 100,471 to 102,983 |
| `claimTokens`, plain token / compliance bond | about 50,000 / 249,951 to 608,411 |
| `sweepCurrency` | 60,416 to 206,924 |
| `sweepUnsoldTokens` | 51,894 to 415,743 |

## What is missing on a chain without Uniswap

The CCA is half of a launch: the other half seeds a v4 pool at the clearing price. Uniswap v4 is not on Hedera, so the auctions end at settlement and there is no pool afterwards. For a bond that is acceptable (holders keep it to maturity), but it is a real gap for anyone wanting the full launch flow there.

## Elsewhere in Uniswap's repos

`Uniswap/uniswap-ai` still sends deployers to the v1.1.0 CCA factory (`0xCCccCcCAE7503Cac057829BF2811De42E16e0bD5`) in eight files, while the CCA README lists v2.1.0 (`0x000000001F26a0044BaA66024e7b6599c61963F8`) as the recommended version for production use; the plugin also uses the old `initializeDistribution` interface (renamed `create` in v2.0.0) and says the factory transfers the tokens, which no version does. Rechecked on 5 Dec 2026; I found no issue or PR about it. I wrote the fix as a pull request, but the repository only lets collaborators open pull requests, so I am listing it here as an issue rather than filing anything.

Issue, as I would file it: **the CCA plugin's deployer instructions don't match the recommended factory.**

- The plugin's README, CLAUDE.md, deployer skill, docs pages and deployer eval use the v1.1.0 factory, while the CCA README recommends v2.1.0. v2.1.0 has code on Mainnet, Unichain, Base, Arbitrum, Sepolia and Unichain Sepolia (read from public RPCs, 5 Dec 2026).
- They call `initializeDistribution`; v2.0.0 renamed it `create` (CCA #356), which returns `IDistributor`.
- The deployer script approves the factory and says the factory transfers `amount` tokens to the auction. Neither the v1.1.0 nor the v2.1.0 factory moves tokens; the script has to transfer them to the auction before `onTokensReceived()`, which reverts `InvalidTokenAmountReceived` on a short balance.
- The sweep section predates v2.0.0: `sweepCurrency()` is now `fundsRecipient`-only, `sweepUnsoldTokens()` is `tokensRecipient`-only (`NotAuthorized`, #329), the protocol fee comes out of the currency sweep (#340), and the currency sweep is a no-op on an auction that did not graduate (#343).
