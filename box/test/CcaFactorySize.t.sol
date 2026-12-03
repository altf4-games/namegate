// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ContinuousClearingAuctionFactory} from "continuous-clearing-auction/ContinuousClearingAuctionFactory.sol";

/// Hedera rejects contracts over 24,576 bytes of runtime code. Uniswap's factory sits close to that
/// limit (24,214 bytes when built through its own via-IR profile), so a change of compiler settings
/// here would silently make it undeployable. This pins the settings that matter.
contract CcaFactorySizeTest is Test {
    uint256 internal constant HEDERA_CODE_SIZE_LIMIT = 24_576;

    function test_factoryFitsTheHederaContractSizeLimit() public {
        ContinuousClearingAuctionFactory factory = new ContinuousClearingAuctionFactory(address(0xBEEF));
        uint256 size = address(factory).code.length;
        assertGt(size, 0, "factory has no runtime code");
        assertLe(size, HEDERA_CODE_SIZE_LIMIT, "factory exceeds the Hedera contract size limit");
    }
}
