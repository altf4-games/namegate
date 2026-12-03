// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Test doubles for BondServicer. Used ONLY by box/test; never deployed anywhere.
//
// What they can and cannot prove: they isolate the servicer's own accounting (waterfall, arrears, scheduling
// failure handling) so it can be fuzzed cheaply. They do NOT prove that the real
// Schedule Service at 0x16b behaves like MockHss, or that TpmTrust accepts a real signature: the real
// TpmTrust is exercised in BondServicerIntegration.t.sol on real chip data, and the real Schedule Service by
// the live chain run on Hedera testnet.

/// Stands in for TpmTrust.settleBatch. Accepts anything unless told to reject; records the caller.
contract MockTrust {
    uint256 public nonce;
    bool public rejects;
    address public lastCaller;
    bytes32 public lastEkHash;
    bytes32 public lastRoot;
    uint256 public lastTotal;

    error Rejected();

    function setRejects(bool r) external {
        rejects = r;
    }

    function settleBatch(bytes32 ekHash, bytes32 root, uint256 total, bytes calldata) external returns (uint256 n) {
        if (rejects) revert Rejected();
        lastCaller = msg.sender;
        lastEkHash = ekHash;
        lastRoot = root;
        lastTotal = total;
        n = nonce++;
    }
}

/// Stands in for the Hedera Schedule Service at 0x16b (HIP-1215 scheduleCallWithPayer and HIP-755 authorizeSchedule).
/// Etched at that address. Records every schedule and who signed it.
contract MockHss {
    struct Call {
        address to;
        address payer;
        uint256 expiry;
        uint256 gasLimit;
        uint64 value;
        bytes data;
    }

    Call[] public calls;
    address[] public signedSchedules;
    address[] public signers;
    int64 public rcOverride; // 0 = answer 22 (SUCCESS)
    int64 public signRcOverride; // 0 = answer 22
    bool public reverts;
    bool public signReverts;

    function setRc(int64 rc) external {
        rcOverride = rc;
    }

    function setSignRc(int64 rc) external {
        signRcOverride = rc;
    }

    function setReverts(bool r) external {
        reverts = r;
    }

    function setSignReverts(bool r) external {
        signReverts = r;
    }

    function callCount() external view returns (uint256) {
        return calls.length;
    }

    function signedCount() external view returns (uint256) {
        return signedSchedules.length;
    }

    function last() external view returns (Call memory) {
        return calls[calls.length - 1];
    }

    function scheduleAddress(uint256 index) public pure returns (address) {
        return address(uint160(0x5c4ed000 + index));
    }

    function scheduleCallWithPayer(address to, address payer, uint256 expiry, uint256 gasLimit, uint64 value, bytes calldata data)
        external
        returns (int64 rc, address schedule)
    {
        if (reverts) revert("hss down");
        calls.push(Call(to, payer, expiry, gasLimit, value, data));
        rc = rcOverride == 0 ? int64(22) : rcOverride;
        schedule = scheduleAddress(calls.length);
    }

    function authorizeSchedule(address schedule) external returns (int64 rc) {
        if (signReverts) revert("signing down");
        signedSchedules.push(schedule);
        signers.push(msg.sender);
        rc = signRcOverride == 0 ? int64(22) : signRcOverride;
    }
}

/// An operator that tries to re-enter withdrawOperator() from its receive().
contract ReentrantOperator {
    address public servicer;
    uint256 public received;
    uint256 public reentryAttempts;
    bool public reentryReverted;

    function arm(address s) external {
        servicer = s;
    }

    function withdraw() external {
        (bool ok,) = servicer.call(abi.encodeWithSignature("withdrawOperator()"));
        require(ok, "withdraw failed");
    }

    receive() external payable {
        received += msg.value;
        reentryAttempts++;
        if (reentryAttempts == 1) {
            (bool ok,) = servicer.call(abi.encodeWithSignature("withdrawOperator()"));
            reentryReverted = !ok;
        }
    }
}

/// Rejects every plain transfer (no receive or fallback), to stand in for a distributor that cannot take funds.
contract RejectsFunds {}
