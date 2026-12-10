// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {AccessControl} from "../auth/AccessControl.sol";
import {Roles} from "../libraries/Roles.sol";
import {SchemaRegistry} from "./SchemaRegistry.sol";
import {IRevocationRegistry} from "../interfaces/IRevocationRegistry.sol";

/**
 * @title CredentialDefinitionRegistry
 * @notice Definições de credencial (CredDef) de cada emissor (RF02).
 *
 * Liga: esquema (SchemaRegistry) + lista de revogação (RevocationRegistry)
 *       + chave pública do emissor.
 *
 * RNF02: a CredDef NÃO contém credenciais nem PII. Só a "definição" pública
 * (esquema, lista, chave pública) que o validador usa para checar assinaturas.
 */
contract CredentialDefinitionRegistry is AccessControl {
    struct CredDef {
        string issuerDid;
        bytes32 schemaId;
        bytes32 revocationListId;
        bytes publicKey; // chave pública usada para verificar a assinatura da VC
        string tag;
        uint64 createdAt;
        bool exists;
    }

    SchemaRegistry public immutable schemaRegistry;
    IRevocationRegistry public immutable revocationRegistry;

    // credDefId => definição
    mapping(bytes32 => CredDef) private _credDefs;

    event CredentialDefinitionCreated(
        bytes32 indexed credDefId,
        string issuerDid,
        bytes32 indexed schemaId,
        bytes32 indexed revocationListId,
        string tag
    );

    constructor(address roleControl_, address schemaRegistry_, address revocationRegistry_)
        AccessControl(roleControl_)
    {
        require(schemaRegistry_ != address(0) && revocationRegistry_ != address(0), "CredDef: dep zero");
        schemaRegistry = SchemaRegistry(schemaRegistry_);
        revocationRegistry = IRevocationRegistry(revocationRegistry_);
    }

    /**
     * @notice Cria uma definição de credencial (RF02). Apenas EMISSOR.
     * @return credDefId = keccak256(issuerDid, schemaId, tag)
     */
    function createCredentialDefinition(
        string calldata issuerDid,
        bytes32 schemaId,
        bytes32 revocationListId,
        bytes calldata publicKey,
        string calldata tag
    ) external onlyRole(Roles.EMISSOR) returns (bytes32 credDefId) {
        require(schemaRegistry.exists(schemaId), "CredDef: esquema inexistente");
        require(revocationRegistry.listExists(revocationListId), "CredDef: lista inexistente");
        require(publicKey.length > 0, "CredDef: publicKey vazia");

        credDefId = keccak256(abi.encode(issuerDid, schemaId, tag));
        require(!_credDefs[credDefId].exists, "CredDef: ja existe");

        _credDefs[credDefId] = CredDef({
            issuerDid: issuerDid,
            schemaId: schemaId,
            revocationListId: revocationListId,
            publicKey: publicKey,
            tag: tag,
            createdAt: uint64(block.timestamp),
            exists: true
        });

        emit CredentialDefinitionCreated(credDefId, issuerDid, schemaId, revocationListId, tag);
    }

    function exists(bytes32 credDefId) external view returns (bool) {
        return _credDefs[credDefId].exists;
    }

    function getCredentialDefinition(bytes32 credDefId)
        external
        view
        returns (
            string memory issuerDid,
            bytes32 schemaId,
            bytes32 revocationListId,
            bytes memory publicKey,
            string memory tag,
            uint64 createdAt
        )
    {
        CredDef storage c = _credDefs[credDefId];
        require(c.exists, "CredDef: inexistente");
        return (c.issuerDid, c.schemaId, c.revocationListId, c.publicKey, c.tag, c.createdAt);
    }
}
