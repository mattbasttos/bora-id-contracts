// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {IRoleControl} from "../interfaces/IRoleControl.sol";
import {Roles} from "../libraries/Roles.sol";

/**
 * @title RoleControl
 * @notice Controle de papéis com hierarquia validada (RF01, RF11, RNF04).
 *
 * Hierarquia de administração:
 *   - TRUSTEE administra: TRUSTEE, GESTOR
 *   - GESTOR  administra: EMISSOR, OPERADOR
 *
 * O deployer informa o `rootTrustee`, que recebe o papel TRUSTEE na criação.
 */
contract RoleControl is IRoleControl {
    // account => role => possui?
    mapping(address => mapping(bytes32 => bool)) private _roles;

    // role => role administrador
    mapping(bytes32 => bytes32) private _roleAdmin;

    constructor(address rootTrustee) {
        require(rootTrustee != address(0), "RoleControl: trustee zero");

        // Define quem administra cada papel
        _roleAdmin[Roles.TRUSTEE] = Roles.TRUSTEE;
        _roleAdmin[Roles.GESTOR] = Roles.TRUSTEE;
        _roleAdmin[Roles.EMISSOR] = Roles.GESTOR;
        _roleAdmin[Roles.OPERADOR] = Roles.GESTOR;

        // Concede o papel raiz
        _roles[rootTrustee][Roles.TRUSTEE] = true;
        emit RoleAssigned(Roles.TRUSTEE, rootTrustee, msg.sender);
    }

    modifier onlyRoleAdmin(bytes32 role) {
        bytes32 admin = _roleAdmin[role];
        require(_roles[msg.sender][admin], "RoleControl: sender nao e admin do papel");
        _;
    }

    /// @inheritdoc IRoleControl
    function assignRole(bytes32 role, address account) external onlyRoleAdmin(role) {
        require(account != address(0), "RoleControl: account zero");
        if (!_roles[account][role]) {
            _roles[account][role] = true;
            emit RoleAssigned(role, account, msg.sender);
        }
    }

    /// @inheritdoc IRoleControl
    function revokeRole(bytes32 role, address account) external onlyRoleAdmin(role) {
        if (_roles[account][role]) {
            _roles[account][role] = false;
            emit RoleRevoked(role, account, msg.sender);
        }
    }

    /// @inheritdoc IRoleControl
    function hasRole(bytes32 role, address account) external view returns (bool) {
        return _roles[account][role];
    }

    /// @inheritdoc IRoleControl
    function getRoleAdmin(bytes32 role) external view returns (bytes32) {
        return _roleAdmin[role];
    }

    // Conveniências de leitura (úteis para o front e scripts)
    function TRUSTEE() external pure returns (bytes32) {
        return Roles.TRUSTEE;
    }

    function GESTOR() external pure returns (bytes32) {
        return Roles.GESTOR;
    }

    function EMISSOR() external pure returns (bytes32) {
        return Roles.EMISSOR;
    }

    function OPERADOR() external pure returns (bytes32) {
        return Roles.OPERADOR;
    }
}
