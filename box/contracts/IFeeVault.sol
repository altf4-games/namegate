// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface IFeeVault {
    /// Signs `schedule` as its payer. Returns the Schedule Service's response code (22 is SUCCESS), 0 if the call failed.
    function authorize(address schedule) external returns (int64 rc);
}
