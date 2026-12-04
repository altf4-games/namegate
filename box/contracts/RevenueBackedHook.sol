// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IValidationHook} from "continuous-clearing-auction/interfaces/IValidationHook.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IMandateSource} from "./IMandateSource.sol";
import {IEligibility} from "./MandateValidationHook.sol";

/// What the hook reads from the borrower: `BondServicer.totalCredited`, the revenue that TPM-signed batches have
/// credited so far (a batch credits only after `TpmTrust` verified the chip's signature, and only cash actually held).
interface IRevenueSource {
    function totalCredited() external view returns (uint256);
}

/**
 * @title RevenueBackedHook
 * @notice A Uniswap CCA validation hook that lets a machine borrow only against the revenue its chip has proven.
 *
 * Every bid must pass two kinds of limit, both checked inside the auction's own `submitBid`:
 *
 *   1. The lender's mandate, exactly as `MandateValidationHook` enforces it: the caller is the bound auction, the bidder
 *      is the owner, the owner is eligible to hold the bond, a mandate is mirrored for the owner, the price is within
 *      the owner's price cap and the owner's cumulative commitment within its exposure cap.
 *   2. The borrower's revenue limit: everything committed in this auction, by all bidders together, may not exceed
 *      `revenueMultipleBps / 10,000` times the revenue the servicer has credited from TPM-signed batches. The limit is
 *      read at the moment of each bid, so every paid call the box settles raises it for the next bid; nobody updates it.
 *
 * The mandate is checked first, so a bid over its own caps reports that, not the revenue limit.
 *
 * Commitment is gross, like the mandate's exposure: an outbid and refunded bid still counts, so a bidder cannot cycle
 * capital through the limit. That errs on the side of lending less.
 *
 * What the limit does NOT prove: that the revenue came from independent buyers. The chip proves which machine signed
 * the receipts, not who paid; the lender agents judge the payers. The limit is a ceiling, not an endorsement.
 *
 * Written as its own contract rather than an edit of `MandateValidationHook`, so the source of the hook already
 * deployed and verified stays as it was. The mandate checks below are the same code.
 *
 * DEPLOYER POWER, stated: the deployer chooses the multiple and the revenue source at construction (both immutable)
 * and binds the auction address once. After that nobody can change anything.
 */
contract RevenueBackedHook is IValidationHook {
    uint256 private constant Q96 = 1 << 96;
    uint256 private constant BPS = 10_000;

    IMandateSource public immutable mandates;
    IEligibility public immutable eligibility;
    IRevenueSource public immutable revenue;
    /// 10**decimals of the auctioned bond token (1e6 for NGB).
    uint256 public immutable tokenUnit;
    /// The revenue limit as a multiple of credited revenue, in basis points (10,000 = 1x).
    uint256 public immutable revenueMultipleBps;
    address public immutable deployer;

    address public auction;
    /// Currency (tinybar) each owner has committed through accepted bids.
    mapping(address => uint256) public spent;
    /// Currency (tinybar) committed through accepted bids by everyone together.
    uint256 public totalCommitted;

    event AuctionBound(address indexed auction);
    event BidValidated(address indexed owner, uint256 maxPrice, uint256 amount, uint256 ownerTotal, uint256 totalCommitted, uint256 revenueLimit);

    error ZeroAddress();
    error ZeroTokenUnit();
    error ZeroMultiple();
    error NotDeployer();
    error AlreadyBound();
    error NotAuction(address caller);
    error SenderNotOwner(address sender, address owner);
    error NotEligible(address owner);
    error NoMandate(address owner);
    error PriceAboveMandate(uint256 maxPrice, uint256 cap);
    error ExposureAboveMandate(uint256 total, uint256 cap);
    error AboveRevenueLimit(uint256 totalCommitted, uint256 revenueLimit);

    constructor(IMandateSource _mandates, IEligibility _eligibility, IRevenueSource _revenue, uint256 _tokenUnit, uint256 _revenueMultipleBps) {
        if (address(_mandates) == address(0) || address(_eligibility) == address(0) || address(_revenue) == address(0)) revert ZeroAddress();
        if (_tokenUnit == 0) revert ZeroTokenUnit();
        if (_revenueMultipleBps == 0) revert ZeroMultiple();
        mandates = _mandates;
        eligibility = _eligibility;
        revenue = _revenue;
        tokenUnit = _tokenUnit;
        revenueMultipleBps = _revenueMultipleBps;
        deployer = msg.sender;
    }

    function bindAuction(address a) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (auction != address(0)) revert AlreadyBound();
        if (a == address(0)) revert ZeroAddress();
        auction = a;
        emit AuctionBound(a);
    }

    /// The most that may be committed in this auction right now: credited revenue times the multiple, rounded down.
    function revenueLimit() public view returns (uint256) {
        return Math.mulDiv(revenue.totalCredited(), revenueMultipleBps, BPS);
    }

    /// The price cap in the auction's units: Q96 currency per raw token unit, rounded down, saturating.
    function priceCapQ96(uint256 capPerToken) public view returns (uint256) {
        uint256 ceiling = Math.mulDiv(type(uint256).max, tokenUnit, Q96);
        if (capPerToken >= ceiling) return type(uint256).max;
        return Math.mulDiv(capPerToken, Q96, tokenUnit);
    }

    function validate(uint256 maxPrice, uint128 amount, address owner, address sender, bytes calldata) external override {
        if (auction == address(0) || msg.sender != auction) revert NotAuction(msg.sender);
        if (sender != owner) revert SenderNotOwner(sender, owner);
        if (!eligibility.isAuthorized(owner)) revert NotEligible(owner);

        (bool set, uint256 capPerToken, uint256 capExposure) = mandates.mandateOf(owner);
        if (!set) revert NoMandate(owner);

        uint256 cap = priceCapQ96(capPerToken);
        if (maxPrice > cap) revert PriceAboveMandate(maxPrice, cap);

        uint256 ownerTotal = spent[owner] + amount;
        if (ownerTotal > capExposure) revert ExposureAboveMandate(ownerTotal, capExposure);

        uint256 committed = totalCommitted + amount;
        uint256 limit = revenueLimit();
        if (committed > limit) revert AboveRevenueLimit(committed, limit);

        spent[owner] = ownerTotal;
        totalCommitted = committed;
        emit BidValidated(owner, maxPrice, amount, ownerTotal, committed, limit);
    }
}
