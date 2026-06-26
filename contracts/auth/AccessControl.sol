// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {IRoleControl} from "../interfaces/IRoleControl.sol";

/**
 * @title AccessControl
 * @notice Base abstrata com modificadores reutilizáveis de papel (RNF04).
 *         Todo contrato administrativo herda desta base e referencia o
 *         RoleControl único da rede.
 */
abstract contract AccessControl {
    IRoleControl public immutable roleControl;

    error MissingRole(bytes32 role, address account);

    constructor(address roleControl_) {
        require(roleControl_ != address(0), "AccessControl: roleControl zero");
        roleControl = IRoleControl(roleControl_);
    }

    /// @notice Exige que o chamador possua `role`.
    modifier onlyRole(bytes32 role) {
        if (!roleControl.hasRole(role, msg.sender)) {
            revert MissingRole(role, msg.sender);
        }
        _;
    }

    /// @notice Exige que o chamador possua pelo menos um entre dois papéis.
    modifier onlyAnyRole(bytes32 roleA, bytes32 roleB) {
        if (!roleControl.hasRole(roleA, msg.sender) && !roleControl.hasRole(roleB, msg.sender)) {
            revert MissingRole(roleA, msg.sender);
        }
        _;
    }

    function _hasRole(bytes32 role, address account) internal view returns (bool) {
        return roleControl.hasRole(role, account);
    }
}
