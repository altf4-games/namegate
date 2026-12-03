// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// The one TpmTrust function the servicer calls. TpmTrust only lets the bond a chip is pledged to consume its batches.
interface ITpmTrust {
    function settleBatch(bytes32 ekHash, bytes32 root, uint256 total, bytes calldata signature) external returns (uint256 nonce);
}
