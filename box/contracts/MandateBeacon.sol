// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {IRouterClient} from "@chainlink/contracts-ccip/contracts/interfaces/IRouterClient.sol";
import {Client} from "@chainlink/contracts-ccip/contracts/libraries/Client.sol";

/// Subset of ENSv2's registry the beacon reads (same functions NameGate's compliance beacon uses).
interface IMandateRegistry {
    function getResolver(string calldata label) external view returns (address);
    function getExpiry(uint256 anyId) external view returns (uint64);
    function findOwner(string calldata label) external view returns (address);
}

interface IMandateTextResolver {
    function text(bytes32 node, string calldata key) external view returns (string memory);
}

/**
 * @title MandateBeacon
 * @notice Reads an agent's mandate from its ENS name on Sepolia and ships it to Hedera over Chainlink CCIP.
 *
 * The mandate is two text records the human writes on the agent's name:
 *   `mandate.max-price`     the highest price the agent may bid, in tinybar per whole bond token
 *   `mandate.max-exposure`  the most currency the agent may commit in total, in tinybar
 * Both are plain decimal integers. Anything else (empty, a decimal point, a sign, a space, a number that does
 * not fit 256 bits) makes the whole mandate invalid: fail closed, so a typo stops an agent and never widens it.
 *
 * Same shape as NameGate's `ENSComplianceBeacon`, deliberately: `publish` is permissionless, takes no address,
 * reads the records in the same transaction that calls `ccipSend`, and binds the verdict to whoever the
 * registry says owns the name, so nobody is ever asked what a record says. CCIP is trusted for delivery only.
 * This is a separate contract because the compliance beacon is audited and deployed, reads exactly four fixed
 * keys into a fixed struct, and its mirror stores only a boolean per address.
 *
 * Eligibility is not decided here. Whether the agent's owner address may hold the bond is the compliance
 * mirror's answer; this pair carries only the caps.
 */
contract MandateBeacon {
    IMandateRegistry public immutable registry;
    /// `namehash("namegate.eth")`: agent nodes derive from it and the label, as in the compliance beacon.
    bytes32 public immutable parentNode;
    IRouterClient public immutable router;
    uint64 public immutable destinationChainSelector;
    /// The `MandateMirror` on Hedera.
    address public immutable receiver;
    /// The only resolver whose records this beacon believes.
    address public immutable expectedResolver;
    uint256 public immutable destinationGasLimit;

    string public constant KEY_MAX_PRICE = "mandate.max-price";
    string public constant KEY_MAX_EXPOSURE = "mandate.max-exposure";

    struct MandateRecord {
        address resolver;
        /// The name's holder per the registry; zero when expired or unregistered. The verdict binds to this.
        address owner;
        bytes32 node;
        string maxPriceText;
        string maxExposureText;
        uint256 maxPrice;
        uint256 maxExposure;
        bool valid;
    }

    event MandatePublished(bytes32 indexed messageId, string label, address indexed owner, bool valid, uint256 fee);

    error EmptyLabel();
    error ZeroAddress();
    error ZeroGasLimit();
    error InsufficientFee(uint256 required, uint256 provided);

    constructor(
        IMandateRegistry _registry,
        bytes32 _parentNode,
        address _expectedResolver,
        IRouterClient _router,
        uint64 _destinationChainSelector,
        address _receiver,
        uint256 _destinationGasLimit
    ) {
        if (address(_registry) == address(0) || address(_router) == address(0) || _receiver == address(0) || _expectedResolver == address(0)) {
            revert ZeroAddress();
        }
        if (_destinationGasLimit == 0) revert ZeroGasLimit();
        registry = _registry;
        parentNode = _parentNode;
        expectedResolver = _expectedResolver;
        router = _router;
        destinationChainSelector = _destinationChainSelector;
        receiver = _receiver;
        destinationGasLimit = _destinationGasLimit;
    }

    function nodeFor(string calldata label) public view returns (bytes32) {
        return keccak256(abi.encodePacked(parentNode, keccak256(bytes(label))));
    }

    /// Free, callable by anyone: what the beacon would publish for `label` right now.
    function readMandate(string calldata label) public view returns (MandateRecord memory r) {
        if (bytes(label).length == 0) revert EmptyLabel();
        r.node = nodeFor(label);
        r.resolver = registry.getResolver(label);
        r.owner = registry.findOwner(label);

        // Expired, unregistered or on a resolver this beacon does not trust: invalid, and nothing is read.
        if (r.resolver != expectedResolver) return r;

        IMandateTextResolver res = IMandateTextResolver(r.resolver);
        r.maxPriceText = res.text(r.node, KEY_MAX_PRICE);
        r.maxExposureText = res.text(r.node, KEY_MAX_EXPOSURE);
        (uint256 price, bool okPrice) = parseUint(r.maxPriceText);
        (uint256 exposure, bool okExposure) = parseUint(r.maxExposureText);

        r.valid = r.owner != address(0) && okPrice && okExposure;
        if (r.valid) {
            r.maxPrice = price;
            r.maxExposure = exposure;
        }
    }

    /// Strict decimal parse: digits only, at least one, must fit 256 bits.
    function parseUint(string memory s) public pure returns (uint256 value, bool ok) {
        bytes memory b = bytes(s);
        if (b.length == 0) return (0, false);
        for (uint256 i = 0; i < b.length; i++) {
            uint8 c = uint8(b[i]);
            if (c < 0x30 || c > 0x39) return (0, false);
            uint256 d = c - 0x30;
            if (value > (type(uint256).max - d) / 10) return (0, false);
            value = value * 10 + d;
        }
        return (value, true);
    }

    function quote(string calldata label) public view returns (uint256) {
        return router.getFee(destinationChainSelector, _buildMessage(readMandate(label)));
    }

    /// Reads `label`'s mandate from ENS and forwards it to Hedera. PERMISSIONLESS: any caller pays the fee,
    /// the excess is refunded, and the beacon holds no balance.
    function publish(string calldata label) external payable returns (bytes32 messageId) {
        MandateRecord memory r = readMandate(label);
        Client.EVM2AnyMessage memory message = _buildMessage(r);

        uint256 fee = router.getFee(destinationChainSelector, message);
        if (msg.value < fee) revert InsufficientFee(fee, msg.value);

        messageId = router.ccipSend{value: fee}(destinationChainSelector, message);

        uint256 excess = msg.value - fee;
        if (excess > 0) {
            (bool ok,) = msg.sender.call{value: excess}("");
            require(ok, "refund failed");
        }
        emit MandatePublished(messageId, label, r.owner, r.valid, fee);
    }

    /// Wire format the mirror decodes: (node, owner, valid, maxPrice, maxExposure, source timestamp). The
    /// timestamp orders updates on the mirror, so out-of-order delivery cannot undo a newer cap.
    function _buildMessage(MandateRecord memory r) internal view returns (Client.EVM2AnyMessage memory) {
        return Client.EVM2AnyMessage({
            receiver: abi.encode(receiver),
            data: abi.encode(r.node, r.owner, r.valid, r.maxPrice, r.maxExposure, block.timestamp),
            tokenAmounts: new Client.EVMTokenAmount[](0),
            feeToken: address(0),
            extraArgs: Client._argsToBytes(Client.GenericExtraArgsV2({gasLimit: destinationGasLimit, allowOutOfOrderExecution: true}))
        });
    }
}
