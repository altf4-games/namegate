// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Client} from "@chainlink/contracts-ccip/contracts/libraries/Client.sol";

// Test doubles for MandateBeacon and MandateValidationHook. Used ONLY by box/test; never deployed.
// They isolate the beacon's own reading and parsing. They do NOT prove the real ENSv2 registry, resolver or CCIP
// router behave like these: the live run on Sepolia and Hedera covers that.

contract FakeEnsRegistry {
    mapping(bytes32 => address) public resolvers;
    mapping(bytes32 => address) public owners;
    mapping(bytes32 => uint64) public expiries;

    function set(string calldata label, address resolver, address owner, uint64 expiry) external {
        bytes32 k = keccak256(bytes(label));
        resolvers[k] = resolver;
        owners[k] = owner;
        expiries[k] = expiry;
    }

    function getResolver(string calldata label) external view returns (address) {
        return resolvers[keccak256(bytes(label))];
    }

    function findOwner(string calldata label) external view returns (address) {
        return owners[keccak256(bytes(label))];
    }

    function getExpiry(uint256 anyId) external view returns (uint64) {
        return expiries[bytes32(anyId)];
    }
}

contract FakeResolver {
    mapping(bytes32 => mapping(string => string)) public texts;

    function setText(bytes32 node, string calldata key, string calldata value) external {
        texts[node][key] = value;
    }

    function text(bytes32 node, string calldata key) external view returns (string memory) {
        return texts[node][key];
    }
}

contract FakeRouter {
    uint256 public fee = 0.001 ether;
    uint64 public lastSelector;
    bytes public lastReceiver;
    bytes public lastData;
    bytes public lastExtraArgs;
    address public lastFeeToken;
    uint256 public lastTokenCount;
    uint256 public sends;
    uint256 public lastValue;

    function setFee(uint256 f) external {
        fee = f;
    }

    function getFee(uint64, Client.EVM2AnyMessage memory) external view returns (uint256) {
        return fee;
    }

    function ccipSend(uint64 selector, Client.EVM2AnyMessage calldata message) external payable returns (bytes32) {
        require(msg.value >= fee, "fee");
        lastSelector = selector;
        lastReceiver = message.receiver;
        lastData = message.data;
        lastExtraArgs = message.extraArgs;
        lastFeeToken = message.feeToken;
        lastTokenCount = message.tokenAmounts.length;
        lastValue = msg.value;
        sends++;
        return keccak256(abi.encode(sends, message.data));
    }
}

contract FakeMandateSource {
    struct M {
        bool set;
        uint256 price;
        uint256 exposure;
    }

    mapping(address => M) public m;

    function put(address agent, bool set, uint256 price, uint256 exposure) external {
        m[agent] = M(set, price, exposure);
    }

    function mandateOf(address agent) external view returns (bool, uint256, uint256) {
        M memory x = m[agent];
        return (x.set, x.price, x.exposure);
    }
}

contract FakeEligibility {
    mapping(address => bool) public ok;

    function allow(address a, bool v) external {
        ok[a] = v;
    }

    function isAuthorized(address a) external view returns (bool) {
        return ok[a];
    }
}

/// Stand-in for a compliance-gated security token: like the ATS bond, a transfer reverts unless both the sender and
/// the receiver are authorised on a control list. Minting is unrestricted so a test can fund the seller.
contract ControlledToken is ERC20 {
    FakeEligibility public immutable list;

    error AccountIsBlocked(address account);

    constructor(FakeEligibility _list) ERC20("Controlled Test Bond", "CTB") {
        list = _list;
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && !list.isAuthorized(from)) revert AccountIsBlocked(from);
        if (to != address(0) && !list.isAuthorized(to)) revert AccountIsBlocked(to);
        super._update(from, to, value);
    }
}

/// Stand-in for BondServicer's `totalCredited`: the revenue its TPM-signed batches have credited so far.
contract FakeRevenue {
    uint256 public totalCredited;

    function set(uint256 v) external {
        totalCredited = v;
    }
}
