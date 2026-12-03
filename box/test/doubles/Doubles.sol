// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

// Test doubles for BondServicer. Used ONLY by box/test; never deployed anywhere.
//
// What they can and cannot prove: they isolate the servicer's own accounting (waterfall, arrears, fee
// reconciliation, scheduling failure handling) so it can be fuzzed cheaply. They do NOT prove that the real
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

/// Stands in for the Hedera Schedule Service at 0x16b (HIP-1215 scheduleCall). Etched at that address.
contract MockHss {
    struct Call {
        address to;
        uint256 expiry;
        uint256 gasLimit;
        uint64 value;
        bytes data;
    }

    Call[] public calls;
    int64 public rcOverride; // 0 = answer 22 (SUCCESS)
    bool public reverts;

    function setRc(int64 rc) external {
        rcOverride = rc;
    }

    function setReverts(bool r) external {
        reverts = r;
    }

    function callCount() external view returns (uint256) {
        return calls.length;
    }

    function last() external view returns (Call memory) {
        return calls[calls.length - 1];
    }

    function scheduleCall(address to, uint256 expiry, uint256 gasLimit, uint64 value, bytes calldata data)
        external
        returns (int64 rc, address schedule)
    {
        if (reverts) revert("hss down");
        calls.push(Call(to, expiry, gasLimit, value, data));
        rc = rcOverride == 0 ? int64(22) : rcOverride;
        schedule = address(uint160(0x5c4ed000 + calls.length));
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
