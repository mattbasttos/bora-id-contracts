// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {AccessControl} from "../auth/AccessControl.sol";
import {Roles} from "../libraries/Roles.sol";

/**
 * @title AuditLog
 * @notice Canal genérico de eventos auditáveis (RF03, RF10, RNF11).
 *
 * Qualquer ator com papel reconhecido pode registrar um evento administrativo
 * (ex.: "FRAUDE_DETECTADA", "EMISSOR_SUSPENSO"). Os eventos são `indexed` para
 * facilitar indexação por subgraph / indexer (RF10, RF14).
 *
 * RNF02/RNF12: o campo `detail` jamais deve conter PII — apenas códigos e hashes.
 */
contract AuditLog is AccessControl {
    event AuditEvent(
        bytes32 indexed category,
        address indexed actor,
        bytes32 indexed refHash,
        string detail,
        uint64 timestamp
    );

    constructor(address roleControl_) AccessControl(roleControl_) {}

    modifier onlyKnownActor() {
        require(
            _hasRole(Roles.TRUSTEE, msg.sender) ||
                _hasRole(Roles.GESTOR, msg.sender) ||
                _hasRole(Roles.EMISSOR, msg.sender) ||
                _hasRole(Roles.OPERADOR, msg.sender),
            "AuditLog: ator sem papel"
        );
        _;
    }

    /// @notice Registra um evento auditável (RNF11).
    /// @param category categoria (ex.: keccak256("FRAUDE"))
    /// @param refHash hash de referência (ex.: listId, did hash) — nunca PII
    /// @param detail texto curto não-pessoal
    function logEvent(bytes32 category, bytes32 refHash, string calldata detail) external onlyKnownActor {
        emit AuditEvent(category, msg.sender, refHash, detail, uint64(block.timestamp));
    }
}
