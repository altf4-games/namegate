// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {FeeVault} from "../contracts/FeeVault.sol";
import {MockHss} from "./doubles/Doubles.sol";

/// The vault that pays the servicer's scheduling fees. Against the Schedule Service double: whether the real
/// service accepts the vault's signature inside a tick is shown by the live run (research notes, payer spike).
contract FeeVaultTest is Test {
    FeeVault vault;
    MockHss hss;
    address constant SERVICER = address(0x5e1);
    address constant OWNER = address(0xA11CE);
    address constant HSS = address(0x16b);

    event Authorized(address indexed schedule, int64 rc, bool callOk);

    function setUp() public {
        vm.etch(HSS, address(new MockHss()).code);
        hss = MockHss(HSS);
        vm.prank(OWNER);
        vault = new FeeVault();
        vm.prank(OWNER);
        vault.bind(SERVICER);
    }

    function test_onlyTheBoundServicerCanHaveASignatureMade() public {
        vm.expectRevert(FeeVault.NotServicer.selector);
        vault.authorize(address(0x1234));
        vm.prank(OWNER);
        vm.expectRevert(FeeVault.NotServicer.selector);
        vault.authorize(address(0x1234));
        vm.prank(SERVICER);
        assertEq(vault.authorize(address(0x1234)), 22);
        assertEq(hss.signedSchedules(0), address(0x1234));
        assertEq(hss.signers(0), address(vault));
    }

    function test_anAuthorizationReportsTheServiceResultInsteadOfReverting() public {
        hss.setSignRc(-7);
        vm.expectEmit(true, false, false, true);
        emit Authorized(address(0x77), -7, true);
        vm.prank(SERVICER);
        assertEq(vault.authorize(address(0x77)), -7);
    }

    function test_aRevertingScheduleServiceIsReportedNotPropagated() public {
        hss.setSignReverts(true);
        vm.expectEmit(true, false, false, true);
        emit Authorized(address(0x77), 0, false);
        vm.prank(SERVICER);
        assertEq(vault.authorize(address(0x77)), 0);
    }

    function test_theServicerIsBoundOnceAndOnlyByTheOwner() public {
        FeeVault v2 = new FeeVault();
        vm.prank(OWNER);
        vm.expectRevert(FeeVault.NotOwner.selector);
        v2.bind(SERVICER);
        v2.bind(SERVICER);
        vm.expectRevert(FeeVault.AlreadyBound.selector);
        v2.bind(address(0x99));
        vm.expectRevert(FeeVault.BadConfig.selector);
        new FeeVault().bind(address(0));
    }

    function test_theVaultTakesFundsFromAnyone() public {
        vm.deal(address(this), 100);
        (bool ok,) = address(vault).call{value: 60}("");
        assertTrue(ok);
        assertEq(address(vault).balance, 60);
    }

    function test_onlyTheOwnerWithdrawsAndNotMoreThanItHolds() public {
        vm.deal(address(vault), 100);
        vm.expectRevert(FeeVault.NotOwner.selector);
        vault.withdraw(payable(address(this)), 10);
        uint256 before = OWNER.balance;
        vm.prank(OWNER);
        vault.withdraw(payable(OWNER), 40);
        assertEq(OWNER.balance - before, 40);
        assertEq(address(vault).balance, 60);
        vm.prank(OWNER);
        vm.expectRevert(FeeVault.TransferFailed.selector);
        vault.withdraw(payable(OWNER), 1000);
    }
}
