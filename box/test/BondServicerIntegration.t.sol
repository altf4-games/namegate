// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TpmTrust} from "../contracts/TpmTrust.sol";
import {BondServicer} from "../contracts/BondServicer.sol";
import {FeeVault} from "../contracts/FeeVault.sol";
import {MockHss} from "./doubles/Doubles.sol";
import {CouponDistributor} from "../../contracts/hedera/CouponDistributor.sol";
import {FakeBondCoupons, FakeControlList} from "../../contracts/test/CouponDistributorDoubles.sol";

/// The servicer wired to the REAL TpmTrust and the REAL CouponDistributor, using the real chip's signatures
/// (box/test/data). Only the Schedule Service (not available off Hedera) and the bond's coupon entitlement are
/// stood in for; the live chain run on Hedera testnet covers the Schedule Service.
contract BondServicerIntegrationTest is Test {
    address constant TRUST = 0x5000000000000000000000000000000000000001;
    address constant BOND = 0x7000000000000000000000000000000000000002;
    address constant ADMIN = address(0xA11CE);
    address constant ISSUER = address(0x155);
    address constant OPERATOR = address(0x0e8);
    address constant HOLDER = address(0x401D);
    address constant PAYER = address(0xBEEF);
    bytes32 constant ROOT_X = 0xfbfdb8ad81366f3f9e623236c736fda287574591a6dce07b78ca008814328b10;
    bytes32 constant ROOT_Y = 0x228925e0b1378a8a57583dc7aeec637fdbe42cc0c9ad378ade15a1db2492e324;
    uint256 constant DUE = 200_000_000;

    TpmTrust trust;
    BondServicer s;
    CouponDistributor distributor;
    FakeBondCoupons fakeBond;
    FeeVault vault;
    bytes32 ekHash;
    bytes32[2] roots;
    uint256[2] totals;
    bytes batch0Sig;
    bytes batch1Sig;

    function _hex(string memory f) internal view returns (bytes memory) {
        return vm.parseBytes(string.concat("0x", vm.readFile(string.concat("box/test/data/", f))));
    }

    function setUp() public {
        vm.chainId(296);
        vm.etch(address(0x16b), address(new MockHss()).code);

        deployCodeTo("TpmTrust.sol:TpmTrust", abi.encode(ADMIN, address(0)), TRUST);
        trust = TpmTrust(TRUST);
        vm.prank(ADMIN);
        trust.trustRoot(ROOT_X, ROOT_Y);

        string memory ids = vm.readFile("box/test/data/ids.json");
        ekHash = vm.parseJsonBytes32(ids, ".ekHash");
        bytes32[] memory r = abi.decode(vm.parseJson(ids, ".roots"), (bytes32[]));
        roots = [r[0], r[1]];
        uint256[] memory t = abi.decode(vm.parseJson(ids, ".totals"), (uint256[]));
        totals = [t[0], t[1]];
        batch0Sig = _hex("batch0.sig.hex");
        batch1Sig = _hex("batch1.sig.hex");

        fakeBond = new FakeBondCoupons();
        FakeControlList list = new FakeControlList();
        list.setAuthorized(HOLDER, true);
        distributor = new CouponDistributor(address(fakeBond), address(list), 1);
        fakeBond.setAmount(0, HOLDER, DUE, 1, true);

        vault = new FeeVault();
        deployCodeTo(
            "BondServicer.sol:BondServicer",
            abi.encode(TRUST, ekHash, address(distributor), address(vault), ISSUER, OPERATOR, DUE, 1 days, uint256(3)),
            BOND
        );
        s = BondServicer(payable(BOND));
        vault.bind(BOND);

        // The chip is bound and pledged to the servicer exactly as on chain: certificate, credential, key.
        trust.verifyEk(_hex("ek.hex"), ROOT_X, ROOT_Y);
        bytes memory pub = _hex("pub.hex");
        bytes memory secret = _hex("secret.hex");
        uint256 id = trust.challenge(
            ekHash, keccak256(abi.encodePacked(bytes2(0x000b), sha256(pub))), keccak256(secret), hex"c0de"
        );
        trust.reveal(id, secret, pub);
        trust.pledge(ekHash, BOND, _hex("pledge.sig.hex"));

        vm.deal(PAYER, 10_000_000_000);
    }

    function _cash(uint256 amount) internal {
        vm.prank(PAYER);
        (bool ok,) = BOND.call{value: amount}("");
        require(ok);
    }

    function test_realChipBatchesFlowThroughTheWaterfall() public {
        _cash(totals[0]);
        assertEq(s.settleBatch(roots[0], totals[0], batch0Sig), 500_000_000);
        assertEq(s.reserve(), DUE, "reserve first");
        assertEq(s.operatorOwed(), 300_000_000);

        _cash(totals[1]);
        assertEq(s.settleBatch(roots[1], totals[1], batch1Sig), 125_000_000);
        assertEq(s.reserve(), DUE);
        assertEq(s.operatorOwed(), 425_000_000);
        assertEq(trust.nextNonce(ekHash), 2);
    }

    function test_aSettledRealBatchCannotBeSettledAgain() public {
        _cash(totals[0] * 2);
        s.settleBatch(roots[0], totals[0], batch0Sig);
        vm.expectRevert(TpmTrust.BadSignature.selector);
        s.settleBatch(roots[0], totals[0], batch0Sig);
        assertEq(s.totalCredited(), totals[0]);
    }

    function test_aBatchWithAChangedSignatureIsRefusedAndNothingMoves() public {
        _cash(totals[0]);
        bytes memory bad = batch0Sig;
        bad[7] = bytes1(uint8(bad[7]) ^ 1);
        vm.expectRevert(TpmTrust.BadSignature.selector);
        s.settleBatch(roots[0], totals[0], bad);
        assertEq(s.reserve(), 0);
        assertEq(s.unaccounted(), totals[0]);
    }

    function test_aBatchWithAChangedTotalIsRefused() public {
        _cash(totals[0] + 1);
        vm.expectRevert(TpmTrust.BadSignature.selector);
        s.settleBatch(roots[0], totals[0] + 1, batch0Sig);
    }

    function test_aServicerTheChipIsNotPledgedToCannotUseItsBatches() public {
        BondServicer other = new BondServicer(TRUST, ekHash, address(distributor), address(vault), ISSUER, OPERATOR, DUE, 1 days, 3);
        vm.deal(address(other), totals[0]);
        vm.expectRevert(TpmTrust.NotPledgedBond.selector);
        other.settleBatch(roots[0], totals[0], batch0Sig);
    }

    function test_theCouponReachesARealHolderThroughTheRealDistributor() public {
        _cash(totals[0]);
        s.settleBatch(roots[0], totals[0], batch0Sig);
        uint256 seq = s.scheduleSeq();
        vm.prank(address(vault));
        s.payCoupon(seq);
        assertEq(address(distributor).balance, DUE);

        uint256 before = HOLDER.balance;
        assertEq(distributor.distribute(0, HOLDER), DUE);
        assertEq(HOLDER.balance - before, DUE);
        assertEq(s.reserve(), 0);
    }

    function test_theOperatorIsPaidOnlyAfterTheBatchIsAttested() public {
        _cash(totals[0]);
        vm.prank(OPERATOR);
        vm.expectRevert(BondServicer.NothingOwed.selector);
        s.withdrawOperator();
        s.settleBatch(roots[0], totals[0], batch0Sig);
        vm.prank(OPERATOR);
        assertEq(s.withdrawOperator(), 300_000_000);
        assertEq(OPERATOR.balance, 300_000_000);
    }
}
