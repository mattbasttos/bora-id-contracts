// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

/**
 * @title Roles
 * @notice Constantes dos papéis usados na hierarquia de governança do Bora.ID.
 *
 * Hierarquia (ARCHITECTURE.md §1.4):
 *   TRUSTEE (rede) -> GESTOR (consórcio) -> OPERADOR / EMISSOR (operadora)
 */
library Roles {
    bytes32 internal constant TRUSTEE = keccak256("BORA_ROLE_TRUSTEE");
    bytes32 internal constant GESTOR = keccak256("BORA_ROLE_GESTOR");
    bytes32 internal constant EMISSOR = keccak256("BORA_ROLE_EMISSOR");
    bytes32 internal constant OPERADOR = keccak256("BORA_ROLE_OPERADOR");
}
