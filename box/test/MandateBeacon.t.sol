// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Client} from "@chainlink/contracts-ccip/contracts/libraries/Client.sol";
import {IRouterClient} from "@chainlink/contracts-ccip/contracts/interfaces/IRouterClient.sol";
import {MandateBeacon, IMandateRegistry} from "../contracts/MandateBeacon.sol";
import {FakeEnsRegistry, FakeResolver, FakeRouter} from "./doubles/MandateDoubles.sol";

contract MandateBeaconTest is Test {
    FakeEnsRegistry registry;
    FakeResolver resolver;
    FakeRouter router;
    MandateBeacon beacon;

    bytes32 constant PARENT = keccak256("namegate.eth");
    address constant RECEIVER = address(0xEC31);
    uint64 constant DEST = 222782988166878823;
    address agent = address(0xA1);

    string constant LABEL = "agent-a";

    function setUp() public {
        vm.warp(1_800_000_000);
        registry = new FakeEnsRegistry();
        resolver = new FakeResolver();
        router = new FakeRouter();
        beacon = new MandateBeacon(
            IMandateRegistry(address(registry)), PARENT, address(resolver), IRouterClient(address(router)), DEST, RECEIVER, 400_000
        );
        registry.set(LABEL, address(resolver), agent, uint64(block.timestamp + 365 days));
    }

    function _write(string memory price, string memory exposure) internal {
        bytes32 node = beacon.nodeFor(LABEL);
        resolver.setText(node, "mandate.max-price", price);
        resolver.setText(node, "mandate.max-exposure", exposure);
    }

    // ---- reading ---------------------------------------------------------------------------------------------

    function test_readsTheCapsFromTheNamesTextRecords() public {
        _write("5000000000", "30000000000");
        MandateBeacon.MandateRecord memory r = beacon.readMandate(LABEL);
        assertTrue(r.valid);
        assertEq(r.owner, agent);
        assertEq(r.maxPrice, 5_000_000_000);
        assertEq(r.maxExposure, 30_000_000_000);
        assertEq(r.node, keccak256(abi.encodePacked(PARENT, keccak256(bytes(LABEL)))));
        assertEq(r.maxPriceText, "5000000000");
    }

    function test_aMissingCapMakesTheMandateInvalid() public {
        _write("5000000000", "");
        assertFalse(beacon.readMandate(LABEL).valid);
        _write("", "30000000000");
        assertFalse(beacon.readMandate(LABEL).valid);
    }

    function test_aMalformedCapMakesTheMandateInvalidRatherThanZeroOrPartial() public {
        string[7] memory bad = ["12a", "1.5", "-3", " 7", "1e9", "1/2", "1:2"];
        for (uint256 i; i < bad.length; i++) {
            _write(bad[i], "100");
            assertFalse(beacon.readMandate(LABEL).valid, bad[i]);
            _write("100", bad[i]);
            assertFalse(beacon.readMandate(LABEL).valid, bad[i]);
        }
    }

    function test_aCapAboveUint256IsInvalid() public {
        // 2^256 = 115792089237316195423570985008687907853269984665640564039457584007913129639936
        _write("115792089237316195423570985008687907853269984665640564039457584007913129639936", "1");
        assertFalse(beacon.readMandate(LABEL).valid);
        _write("115792089237316195423570985008687907853269984665640564039457584007913129639935", "1");
        MandateBeacon.MandateRecord memory r = beacon.readMandate(LABEL);
        assertTrue(r.valid, "2^256-1 is the largest representable cap");
        assertEq(r.maxPrice, type(uint256).max);
    }

    function test_aZeroCapIsValidAndMeansNothingAllowed() public {
        _write("0", "0");
        MandateBeacon.MandateRecord memory r = beacon.readMandate(LABEL);
        assertTrue(r.valid);
        assertEq(r.maxPrice, 0);
        assertEq(r.maxExposure, 0);
    }

    function test_leadingZerosParse() public {
        _write("0007", "0100");
        MandateBeacon.MandateRecord memory r = beacon.readMandate(LABEL);
        assertTrue(r.valid);
        assertEq(r.maxPrice, 7);
        assertEq(r.maxExposure, 100);
    }

    function test_anExpiredNameHasNoOwnerAndIsInvalid() public {
        _write("5", "5");
        registry.set(LABEL, address(0), address(0), uint64(block.timestamp - 1));
        MandateBeacon.MandateRecord memory r = beacon.readMandate(LABEL);
        assertFalse(r.valid);
        assertEq(r.owner, address(0));
    }

    function test_aNameOnAnotherResolverIsNotBelieved() public {
        FakeResolver other = new FakeResolver();
        other.setText(beacon.nodeFor(LABEL), "mandate.max-price", "999999");
        other.setText(beacon.nodeFor(LABEL), "mandate.max-exposure", "999999");
        registry.set(LABEL, address(other), agent, uint64(block.timestamp + 1 days));
        MandateBeacon.MandateRecord memory r = beacon.readMandate(LABEL);
        assertFalse(r.valid);
        assertEq(r.maxPrice, 0, "nothing is read from a resolver the beacon does not trust");
    }

    function test_aNameWithoutAnOwnerIsInvalidEvenWithCaps() public {
        _write("5", "5");
        registry.set(LABEL, address(resolver), address(0), uint64(block.timestamp + 1 days));
        assertFalse(beacon.readMandate(LABEL).valid);
    }

    function test_anEmptyLabelReverts() public {
        vm.expectRevert(MandateBeacon.EmptyLabel.selector);
        beacon.readMandate("");
    }

    function test_parseUintDirectly() public view {
        (uint256 v, bool ok) = beacon.parseUint("123456789");
        assertTrue(ok);
        assertEq(v, 123456789);
        (, ok) = beacon.parseUint("");
        assertFalse(ok);
        (, ok) = beacon.parseUint("12 ");
        assertFalse(ok);
    }

    function testFuzz_parseUintRoundTrips(uint256 x) public view {
        (uint256 v, bool ok) = beacon.parseUint(vm.toString(x));
        assertTrue(ok);
        assertEq(v, x);
    }

    // ---- publishing ------------------------------------------------------------------------------------------

    function test_publishSendsWhatItReadToTheReceiver() public {
        _write("5000000000", "30000000000");
        vm.deal(address(this), 1 ether);
        bytes32 id = beacon.publish{value: router.fee()}(LABEL);
        assertEq(router.sends(), 1);
        assertEq(router.lastSelector(), DEST);
        assertEq(abi.decode(router.lastReceiver(), (address)), RECEIVER);
        assertEq(router.lastFeeToken(), address(0));
        assertEq(router.lastTokenCount(), 0);
        (bytes32 node, address owner, bool valid, uint256 price, uint256 exposure, uint256 ts) =
            abi.decode(router.lastData(), (bytes32, address, bool, uint256, uint256, uint256));
        assertEq(node, beacon.nodeFor(LABEL));
        assertEq(owner, agent);
        assertTrue(valid);
        assertEq(price, 5_000_000_000);
        assertEq(exposure, 30_000_000_000);
        assertEq(ts, block.timestamp);
        assertTrue(id != bytes32(0));
    }

    function test_publishCarriesAnInvalidVerdictForARevocation() public {
        _write("junk", "5");
        beacon.publish{value: router.fee()}(LABEL);
        (, address owner, bool valid, uint256 price, uint256 exposure,) =
            abi.decode(router.lastData(), (bytes32, address, bool, uint256, uint256, uint256));
        assertFalse(valid);
        assertEq(owner, agent);
        assertEq(price, 0, "a rejected record carries no caps");
        assertEq(exposure, 0);
    }

    function test_publishForwardsTheConfiguredGasLimitAndAllowsOutOfOrder() public {
        _write("5", "5");
        beacon.publish{value: router.fee()}(LABEL);
        bytes memory expected = Client._argsToBytes(Client.GenericExtraArgsV2({gasLimit: 400_000, allowOutOfOrderExecution: true}));
        assertEq(router.lastExtraArgs(), expected);
    }

    function test_publishRefundsTheExcess() public {
        _write("5", "5");
        uint256 fee = router.fee();
        vm.deal(address(this), 1 ether);
        uint256 before = address(this).balance;
        beacon.publish{value: fee + 0.5 ether}(LABEL);
        assertEq(before - address(this).balance, fee, "only the fee is spent");
        assertEq(address(beacon).balance, 0, "the beacon keeps nothing");
    }

    function test_publishRevertsOnAShortFee() public {
        _write("5", "5");
        uint256 fee = router.fee();
        vm.expectRevert(abi.encodeWithSelector(MandateBeacon.InsufficientFee.selector, fee, fee - 1));
        beacon.publish{value: fee - 1}(LABEL);
    }

    function test_publishIsPermissionless() public {
        _write("5", "5");
        address stranger = address(0x5712);
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        beacon.publish{value: router.fee()}(LABEL);
        assertEq(router.sends(), 1);
    }

    function test_publishCannotBindACapToTheCaller() public {
        _write("5", "5");
        address stranger = address(0x5712);
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        beacon.publish{value: router.fee()}(LABEL);
        (, address owner,,,,) = abi.decode(router.lastData(), (bytes32, address, bool, uint256, uint256, uint256));
        assertEq(owner, agent, "the verdict binds to the registry's owner, never to the caller");
    }

    function test_quoteMatchesTheRouterFee() public {
        _write("5", "5");
        router.setFee(0.0123 ether);
        assertEq(beacon.quote(LABEL), 0.0123 ether);
    }

    function test_publishEmitsWhatWasSent() public {
        _write("5", "9");
        vm.expectEmit(false, true, false, true);
        emit MandateBeacon.MandatePublished(bytes32(0), LABEL, agent, true, router.fee());
        beacon.publish{value: router.fee()}(LABEL);
    }

    // ---- construction ----------------------------------------------------------------------------------------

    function test_constructorRejectsZeroAddresses() public {
        vm.expectRevert(MandateBeacon.ZeroAddress.selector);
        new MandateBeacon(IMandateRegistry(address(0)), PARENT, address(resolver), IRouterClient(address(router)), DEST, RECEIVER, 1);
    }

    function test_constructorRejectsAZeroResolver() public {
        vm.expectRevert(MandateBeacon.ZeroAddress.selector);
        new MandateBeacon(IMandateRegistry(address(registry)), PARENT, address(0), IRouterClient(address(router)), DEST, RECEIVER, 1);
    }

    function test_constructorRejectsAZeroRouter() public {
        vm.expectRevert(MandateBeacon.ZeroAddress.selector);
        new MandateBeacon(IMandateRegistry(address(registry)), PARENT, address(resolver), IRouterClient(address(0)), DEST, RECEIVER, 1);
    }

    function test_constructorRejectsAZeroReceiver() public {
        vm.expectRevert(MandateBeacon.ZeroAddress.selector);
        new MandateBeacon(IMandateRegistry(address(registry)), PARENT, address(resolver), IRouterClient(address(router)), DEST, address(0), 1);
    }

    function test_constructorRejectsAZeroGasLimit() public {
        vm.expectRevert(MandateBeacon.ZeroGasLimit.selector);
        new MandateBeacon(IMandateRegistry(address(registry)), PARENT, address(resolver), IRouterClient(address(router)), DEST, RECEIVER, 0);
    }

    receive() external payable {}
}
