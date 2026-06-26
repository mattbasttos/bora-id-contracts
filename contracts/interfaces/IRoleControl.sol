// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

/**
 * @title IRoleControl
 * @notice Interface pública do controle de papéis (RF01, RF11, RNF04).
 */
interface IRoleControl {
    event RoleAssigned(bytes32 indexed role, address indexed account, address indexed sender);
    event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender);

    /// @notice Atribui um papel a uma conta. Apenas o admin do papel pode chamar.
    function assignRole(bytes32 role, address account) external;

    /// @notice Revoga um papel de uma conta. Apenas o admin do papel pode chamar.
    function revokeRole(bytes32 role, address account) external;

    /// @notice Verifica se `account` possui `role`.
    function hasRole(bytes32 role, address account) external view returns (bool);

    /// @notice Retorna o papel administrador de `role`.
    function getRoleAdmin(bytes32 role) external view returns (bytes32);
}
