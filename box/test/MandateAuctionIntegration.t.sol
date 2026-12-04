// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ContinuousClearingAuctionFactory} from "continuous-clearing-auction/ContinuousClearingAuctionFactory.sol";
import {ContinuousClearingAuction} from "continuous-clearing-auction/ContinuousClearingAuction.sol";
import {AuctionParameters} from "continuous-clearing-auction/interfaces/IContinuousClearingAuction.sol";
import {IContinuousClearingAuction} from "continuous-clearing-auction/interfaces/IContinuousClearingAuction.sol";
import {CurrencyLibrary} from "continuous-clearing-auction/libraries/CurrencyLibrary.sol";
import {ValidationHookLib} from "continuous-clearing-auction/libraries/ValidationHookLib.sol";
import {MandateValidationHook, IEligibility} from "../contracts/MandateValidationHook.sol";
import {IMandateSource} from "../contracts/IMandateSource.sol";
import {FakeMandateSource, FakeEligibility, ControlledToken} from "./doubles/MandateDoubles.sol";

/// The mandate hook inside the real, unmodified Uniswap CCA, selling a compliance-gated token for native currency.
contract MandateAuctionIntegrationTest is Test {
    uint256 internal constant Q96 = 1 << 96;
    uint256 internal constant UNIT = 1e6; // raw units per whole bond token
    uint128 internal constant SUPPLY = 5_000_000; // 5 whole tokens
    uint256 internal constant TICK = Q96 / 100; // 1 currency unit per 100 raw units, so the floor is a clean multiple
    uint256 internal constant FLOOR = TICK * 100; // 1 currency unit per raw unit
    uint24 internal constant STEPS = 40;

    FakeMandateSource mandates;
    FakeEligibility list;
    ControlledToken token;
    MandateValidationHook hook;
    ContinuousClearingAuctionFactory factory;
    ContinuousClearingAuction auction;

    address seller = makeAddr("seller");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    uint64 startBlock;
    uint64 endBlock;

    // alice may pay up to 5 currency units per raw unit and 6e7 in total; bob up to 3 per raw unit and 1e7. The floor is 1 per raw unit, so the supply is worth 5e6 at the floor.
    uint256 constant ALICE_PRICE = 5; // per raw unit, so 5e6 per whole token
    uint256 constant ALICE_EXPOSURE = 6e7;

    function setUp() public {
        mandates = new FakeMandateSource();
        list = new FakeEligibility();
        token = new ControlledToken(list);
        hook = new MandateValidationHook(IMandateSource(address(mandates)), IEligibility(address(list)), UNIT);
        factory = new ContinuousClearingAuctionFactory(address(0)); // no protocol fee controller

        startBlock = uint64(block.number + 1);
        endBlock = startBlock + STEPS;
        bytes memory steps = abi.encodePacked(uint24(10_000_000 / STEPS), uint40(STEPS));
        AuctionParameters memory p = AuctionParameters({
            currency: address(0),
            tokensRecipient: seller,
            fundsRecipient: seller,
            startBlock: startBlock,
            endBlock: endBlock,
            claimBlock: endBlock,
            tickSpacing: TICK,
            validationHook: address(hook),
            floorPrice: FLOOR,
            requiredCurrencyRaised: 1,
            auctionStepsData: steps
        });
        vm.prank(seller);
        auction = ContinuousClearingAuction(payable(address(factory.create(address(token), SUPPLY, abi.encode(p), 0))));
        hook.bindAuction(address(auction));

        list.allow(seller, true);
        list.allow(address(auction), true);
        token.mint(seller, SUPPLY);
        vm.prank(seller);
        token.transfer(address(auction), SUPPLY);
        auction.onTokensReceived();

        mandates.put(alice, true, ALICE_PRICE * UNIT, ALICE_EXPOSURE);
        mandates.put(bob, true, 3 * UNIT, 1e7);
        list.allow(alice, true);
        list.allow(bob, true);
        vm.deal(alice, 100e9);
        vm.deal(bob, 100e9);
        vm.roll(startBlock);
    }

    function _bid(address who, uint256 priceQ96, uint128 amount) internal returns (uint256) {
        vm.prank(who);
        return auction.submitBid{value: amount}(priceQ96, amount, who, "");
    }

    function _hookFailure(bytes memory inner) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(ValidationHookLib.ValidationHookCallFailed.selector, inner);
    }

    // ---- enforcement --------------------------------------------------------------------------------------------

    function test_anInMandateBidIsAcceptedAndItsExposureRecorded() public {
        uint256 id = _bid(alice, ALICE_PRICE * FLOOR, 2e7);
        assertEq(id, 0);
        assertEq(hook.spent(alice), 2e7);
        assertEq(address(auction).balance, 2e7);
    }

    function test_aBidAboveThePriceCapIsRejectedByTheAuctionWithTheHooksReason() public {
        uint256 cap = hook.priceCapQ96(ALICE_PRICE * UNIT);
        uint256 tooHigh = 6 * FLOOR; // on a tick boundary, above the cap
        vm.expectRevert(
            _hookFailure(abi.encodeWithSelector(MandateValidationHook.PriceAboveMandate.selector, tooHigh, cap))
        );
        _bid(alice, tooHigh, 1e7);
        assertEq(hook.spent(alice), 0);
        assertEq(address(auction).balance, 0);
    }

    function test_aBidThatPushesCumulativeExposureOverTheCapIsRejected() public {
        _bid(alice, ALICE_PRICE * FLOOR, 4e7);
        vm.expectRevert(
            _hookFailure(
                abi.encodeWithSelector(MandateValidationHook.ExposureAboveMandate.selector, 7e7, ALICE_EXPOSURE)
            )
        );
        _bid(alice, ALICE_PRICE * FLOOR, 3e7);
        assertEq(hook.spent(alice), 4e7);
        assertEq(address(auction).balance, 4e7);
    }

    function test_twoAgentsWithDifferentMandatesGetDifferentAnswersToTheSameBid() public {
        // The same bid: price 4 per raw unit, 2e7. Alice's mandate allows it, bob's cap is 3 per raw unit.
        _bid(alice, 4 * FLOOR, 2e7);
        vm.expectRevert(
            _hookFailure(abi.encodeWithSelector(MandateValidationHook.PriceAboveMandate.selector, 4 * FLOOR, hook.priceCapQ96(3 * UNIT)))
        );
        _bid(bob, 4 * FLOOR, 2e7);
    }

    function test_aMandateRemovedBeforeABidStopsThatBid() public {
        mandates.put(alice, false, 0, 0);
        vm.expectRevert(_hookFailure(abi.encodeWithSelector(MandateValidationHook.NoMandate.selector, alice)));
        _bid(alice, 2 * FLOOR, 1e7);
    }

    function test_anAgentWhoseHumanLostEligibilityCannotBid() public {
        list.allow(alice, false);
        vm.expectRevert(_hookFailure(abi.encodeWithSelector(MandateValidationHook.NotEligible.selector, alice)));
        _bid(alice, 2 * FLOOR, 1e7);
    }

    function test_nobodyCanBidOnBehalfOfAnotherOwner() public {
        vm.prank(bob);
        vm.expectRevert(
            _hookFailure(abi.encodeWithSelector(MandateValidationHook.SenderNotOwner.selector, bob, alice))
        );
        auction.submitBid{value: 1e7}(2 * FLOOR, 1e7, alice, "");
    }

    function test_theHookCannotBeCalledDirectlyToBurnSomeonesExposure() public {
        vm.expectRevert(abi.encodeWithSelector(MandateValidationHook.NotAuction.selector, address(this)));
        hook.validate(Q96, 1e7, alice, alice, "");
        assertEq(hook.spent(alice), 0);
    }

    // ---- regression: a bid at or below the clearing price -------------------------------------------------------

    function test_aBidAtOrBelowTheClearingPriceRevertsAndLeavesExposureUntouched() public {
        // Alice's large bid pushes the clearing price above the floor.
        _bid(alice, ALICE_PRICE * FLOOR, 2e7);
        vm.roll(startBlock + 10);
        auction.checkpoint();
        uint256 clearing = auction.clearingPrice();
        assertGt(clearing, FLOOR, "demand did not lift the price");

        uint256 before = hook.spent(alice);
        vm.expectRevert(IContinuousClearingAuction.BidMustBeAboveClearingPrice.selector);
        _bid(alice, clearing, 1e6); // inside her mandate, so the hook passes and the auction refuses it
        assertEq(hook.spent(alice), before, "a rejected bid must not count against the mandate");
    }

    // ---- regression: a winner who loses eligibility between bid and claim ----------------------------------------

    function test_aWinnerRevokedBetweenBidAndClaimCannotClaimUntilReauthorised() public {
        uint256 id = _bid(alice, ALICE_PRICE * FLOOR, 1e7);
        vm.roll(endBlock + 1);
        auction.checkpoint();
        vm.prank(alice);
        auction.exitBid(id);

        list.allow(alice, false); // the human's accreditation lapses
        vm.expectRevert(CurrencyLibrary.ERC20TransferFailed.selector);
        auction.claimTokens(id);
        assertEq(token.balanceOf(alice), 0);
        assertEq(token.balanceOf(address(auction)), SUPPLY, "tokens must stay in the auction, not vanish");

        list.allow(alice, true);
        auction.claimTokens(id);
        assertGt(token.balanceOf(alice), 0);
    }

    // ---- full lifecycle with the hook attached --------------------------------------------------------------------

    function test_exitClaimAndSweepsStillWorkWithTheHookAttached() public {
        uint256 id = _bid(alice, ALICE_PRICE * FLOOR, 1e7);
        vm.roll(endBlock + 1);
        auction.checkpoint();
        vm.prank(alice);
        auction.exitBid(id);
        auction.claimTokens(id);
        assertGt(token.balanceOf(alice), 0);

        uint256 sellerBefore = seller.balance;
        vm.prank(seller);
        auction.sweepCurrency();
        assertGt(seller.balance, sellerBefore);
        vm.prank(seller);
        auction.sweepUnsoldTokens();
    }
}
