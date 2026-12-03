// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IFeeVault} from "./IFeeVault.sol";

/// @title FeeVault
/// @notice Pays the Hedera Schedule Service fees of one `BondServicer`'s coupon chain, so those fees never touch
/// the servicer's balance. Anyone may fund it. Its only power over the chain is to sign (HIP-755 `authorizeSchedule`)
/// the schedules its bound servicer creates with this vault as payer.
///
/// Why a separate contract: a contract that pays its own scheduling fees sees them only as a lower balance, after
/// the scheduled call has ended, and cannot tell a fee from a refund or a deposit. Measured on Hedera testnet: the
/// first design credited a rescue deposit as nothing because it was netted against unbooked fees. With the fees on
/// this vault the servicer's balance is exactly what its books say.
///
/// The owner (the deployer, the human issuer's wrapper) can withdraw: the vault holds fee money, not bondholder
/// money, and the issuer already controls when the chain starts. Flagged: a withdrawal that empties the vault ends
/// the chain at its next tick (`kick` restarts it once the vault is funded).
contract FeeVault is IFeeVault {
    address internal constant HSS = address(0x16b);

    address public immutable owner = msg.sender;
    address public servicer;

    event Authorized(address indexed schedule, int64 rc, bool callOk);
    event Bound(address indexed servicer);
    event Withdrawn(address indexed to, uint256 amount);

    error NotOwner();
    error NotServicer();
    error AlreadyBound();
    error BadConfig();
    error TransferFailed();

    receive() external payable {}

    /// One time: the servicer whose schedules this vault signs.
    function bind(address servicer_) external {
        if (msg.sender != owner) revert NotOwner();
        if (servicer != address(0)) revert AlreadyBound();
        if (servicer_ == address(0)) revert BadConfig();
        servicer = servicer_;
        emit Bound(servicer_);
    }

    function authorize(address schedule) external returns (int64 rc) {
        if (msg.sender != servicer) revert NotServicer();
        (bool ok, bytes memory ret) = HSS.call(abi.encodeWithSignature("authorizeSchedule(address)", schedule));
        if (ok && ret.length >= 32) rc = abi.decode(ret, (int64));
        emit Authorized(schedule, rc, ok);
    }

    function withdraw(address payable to, uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(to, amount);
    }
}
