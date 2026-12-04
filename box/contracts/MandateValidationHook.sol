// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IValidationHook} from "continuous-clearing-auction/interfaces/IValidationHook.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IMandateSource} from "./IMandateSource.sol";

/// ATS's external control list interface: the compliance mirror answers whether an address may hold the bond.
interface IEligibility {
    function isAuthorized(address account) external view returns (bool);
}

/**
 * @title MandateValidationHook
 * @notice The Uniswap CCA validation hook that enforces an agent's mandate on every bid. The caps come from
 *         the ENS name the human controls (mirrored to Hedera by `MandateMirror`), so the guardrail lives in
 *         the auction's own call path, not in the agent's code: a bid over the caps reverts even if the model
 *         asked for it.
 *
 * On every `submitBid` the auction calls `validate`. The hook rejects the bid unless:
 *   - the caller is the bound auction (nobody else can spend an agent's exposure),
 *   - the bidder is the owner (nobody can charge exposure to another agent),
 *   - the owner is still eligible to hold the bond (the compliance mirror says so: when the human's
 *     accreditation lapses, the agent's bids stop),
 *   - a mandate is mirrored for the owner,
 *   - the bid's max price is within the price cap, and
 *   - the owner's cumulative committed currency plus this bid is within the exposure cap.
 *
 * Price cap units: `mandate.max-price` is tinybar per WHOLE bond token; the auction's `maxPrice` is currency
 * per raw token unit in Q96, so the cap is converted with `tokenUnit` (10**decimals of the bond) and rounded
 * down, the conservative direction.
 *
 * Exposure is gross: the sum of every accepted bid's amount. A bid that is later outbid and refunded still
 * counts, so an agent cannot recycle capital through the cap. That errs on the side of stopping an agent.
 *
 * Only `submitBid` calls the hook. Exit, claim and sweep are not gated here. Do not revoke an agent's
 * eligibility between its bid and its claim: the bond token's own transfer rules would then block the claim.
 *
 * DEPLOYER POWER, stated: the deployer binds the auction address once (the auction cannot exist before the
 * hook it names, so the address is not known at construction). After that nobody can change it.
 */
contract MandateValidationHook is IValidationHook {
    uint256 private constant Q96 = 1 << 96;

    IMandateSource public immutable mandates;
    IEligibility public immutable eligibility;
    /// 10**decimals of the auctioned bond token (1e6 for NGB).
    uint256 public immutable tokenUnit;
    address public immutable deployer;

    address public auction;
    /// Currency (tinybar) each owner has committed through accepted bids.
    mapping(address => uint256) public spent;

    event AuctionBound(address indexed auction);
    event BidValidated(address indexed owner, uint256 maxPrice, uint256 amount, uint256 totalSpent);

    error ZeroAddress();
    error ZeroTokenUnit();
    error NotDeployer();
    error AlreadyBound();
    error NotAuction(address caller);
    error SenderNotOwner(address sender, address owner);
    error NotEligible(address owner);
    error NoMandate(address owner);
    error PriceAboveMandate(uint256 maxPrice, uint256 cap);
    error ExposureAboveMandate(uint256 total, uint256 cap);

    constructor(IMandateSource _mandates, IEligibility _eligibility, uint256 _tokenUnit) {
        if (address(_mandates) == address(0) || address(_eligibility) == address(0)) revert ZeroAddress();
        if (_tokenUnit == 0) revert ZeroTokenUnit();
        mandates = _mandates;
        eligibility = _eligibility;
        tokenUnit = _tokenUnit;
        deployer = msg.sender;
    }

    function bindAuction(address a) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (auction != address(0)) revert AlreadyBound();
        if (a == address(0)) revert ZeroAddress();
        auction = a;
        emit AuctionBound(a);
    }

    /// The price cap in the auction's units: Q96 currency per raw token unit, rounded down, saturating.
    function priceCapQ96(uint256 capPerToken) public view returns (uint256) {
        // The largest per-token cap whose Q96 value still fits 256 bits.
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

        uint256 total = spent[owner] + amount;
        if (total > capExposure) revert ExposureAboveMandate(total, capExposure);

        spent[owner] = total;
        emit BidValidated(owner, maxPrice, amount, total);
    }
}
