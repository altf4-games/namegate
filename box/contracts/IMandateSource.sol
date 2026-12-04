// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// What the validation hook reads: the caps a human wrote on an agent's ENS name, as mirrored onto Hedera.
interface IMandateSource {
    /// `set` is false when no mandate is mirrored for `agent`, or when it was revoked.
    /// `maxPrice` is tinybar per whole bond token; `maxExposure` is the most currency (tinybar) the agent may commit in total.
    function mandateOf(address agent) external view returns (bool set, uint256 maxPrice, uint256 maxExposure);
}
