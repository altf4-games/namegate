// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ContinuousClearingAuctionFactory} from "continuous-clearing-auction/ContinuousClearingAuctionFactory.sol";
import {ContinuousClearingAuction} from "continuous-clearing-auction/ContinuousClearingAuction.sol";
import {AuctionParameters} from "continuous-clearing-auction/interfaces/IContinuousClearingAuction.sol";
import {ValidationHookLib} from "continuous-clearing-auction/libraries/ValidationHookLib.sol";
import {RevenueBackedHook, IRevenueSource} from "../contracts/RevenueBackedHook.sol";
import {IEligibility} from "../contracts/MandateValidationHook.sol";
import {IMandateSource} from "../contracts/IMandateSource.sol";
import {FakeMandateSource, FakeEligibility, FakeRevenue, ControlledToken} from "./doubles/MandateDoubles.sol";

/// The revenue-backed hook inside the real, unmodified Uniswap CCA: the borrower's proven revenue caps what the auction accepts.
contract RevenueAuctionIntegrationTest is Test {
    uint256 internal constant Q96 = 1 << 96;
    uint256 internal constant UNIT = 1e6;
    uint128 internal constant SUPPLY = 5_000_000;
    uint256 internal constant TICK = Q96 / 100;
    uint256 internal constant FLOOR = TICK * 100;

    FakeMandateSource mandates;
    FakeEligibility list;
    FakeRevenue revenue;
    ControlledToken token;
    RevenueBackedHook hook;
    ContinuousClearingAuctionFactory factory;
    ContinuousClearingAuction auction;

    address seller = makeAddr("seller");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    uint64 startBlock;
    uint64 endBlock;

    function _open(uint40 blocks) internal {
        hook = new RevenueBackedHook(IMandateSource(address(mandates)), IEligibility(address(list)), IRevenueSource(address(revenue)), UNIT, 10_000);
        startBlock = uint64(block.number + 1);
        endBlock = startBlock + blocks;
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
            auctionStepsData: abi.encodePacked(uint24(10_000_000 / blocks), blocks)
        });
        vm.prank(seller);
        auction = ContinuousClearingAuction(payable(address(factory.create(address(token), SUPPLY, abi.encode(p), bytes32(uint256(blocks))))));
        hook.bindAuction(address(auction));
        list.allow(address(auction), true);
        token.mint(seller, SUPPLY);
        vm.prank(seller);
        token.transfer(address(auction), SUPPLY);
        auction.onTokensReceived();
        vm.roll(startBlock);
    }

    function setUp() public {
        mandates = new FakeMandateSource();
        list = new FakeEligibility();
        revenue = new FakeRevenue();
        token = new ControlledToken(list);
        factory = new ContinuousClearingAuctionFactory(address(0));
        list.allow(seller, true);
        for (uint256 i; i < 2; i++) {
            address who = i == 0 ? alice : bob;
            mandates.put(who, true, 5 * UNIT, 1e9);
            list.allow(who, true);
            vm.deal(who, 100e9);
        }
        revenue.set(3e7); // the chip has proven 3e7 of revenue: the auction may take 3e7 at 1x
        _open(40);
    }

    function _bid(address who, uint128 amount) internal returns (uint256) {
        vm.prank(who);
        return auction.submitBid{value: amount}(5 * FLOOR, amount, who, "");
    }

    function _hookFailure(bytes memory inner) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(ValidationHookLib.ValidationHookCallFailed.selector, inner);
    }

    function test_aBidInsideTheRevenueLimitIsAcceptedByTheAuction() public {
        _bid(alice, 2e7);
        assertEq(hook.totalCommitted(), 2e7);
        assertEq(address(auction).balance, 2e7);
    }

    function test_aBidOverTheRevenueLimitIsRejectedByTheAuctionWithTheHooksReason() public {
        _bid(alice, 2e7);
        vm.expectRevert(_hookFailure(abi.encodeWithSelector(RevenueBackedHook.AboveRevenueLimit.selector, 4e7, 3e7)));
        _bid(bob, 2e7);
        assertEq(address(auction).balance, 2e7, "the rejected currency never entered the auction");
        assertEq(hook.totalCommitted(), 2e7);
    }

    function test_whenTheBoxEarnsMoreTheSameBidGoesThrough() public {
        _bid(alice, 2e7);
        vm.expectRevert();
        _bid(bob, 2e7);
        revenue.set(4e7); // more chip-signed revenue credited
        _bid(bob, 2e7);
        assertEq(hook.totalCommitted(), 4e7);
        assertEq(address(auction).balance, 4e7);
    }

    function test_exitClaimAndSweepsStillWorkWithTheRevenueHookAttached() public {
        uint256 id = _bid(alice, 1e7);
        vm.roll(endBlock + 1);
        auction.checkpoint();
        vm.prank(alice);
        auction.exitBid(id);
        auction.claimTokens(id);
        assertGt(token.balanceOf(alice), 0);
        vm.prank(seller);
        auction.sweepCurrency();
        vm.prank(seller);
        auction.sweepUnsoldTokens();
    }

    /// The standing auction: a schedule of 400,000 blocks (about 9 days of 2-second blocks) is accepted by the factory,
    /// and bids are taken near its start and near its end.
    function test_aStandingAuctionOfFourHundredThousandBlocksOpensAndTakesBids() public {
        _open(400_000);
        _bid(alice, 1e7);
        vm.roll(endBlock - 10);
        _bid(bob, 1e7);
        assertEq(hook.totalCommitted(), 2e7);
    }
}
