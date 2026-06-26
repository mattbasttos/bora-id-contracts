// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {AccessControl} from "../auth/AccessControl.sol";
import {Roles} from "../libraries/Roles.sol";

/**
 * @title SchemaRegistry
 * @notice Esquemas de credenciais plugáveis (RF02, RF13).
 *
 * Cada esquema descreve os atributos de um tipo de credencial
 * (estudante, idoso, PCD, etc.). Novos esquemas podem ser criados a
 * qualquer momento por um EMISSOR — é o que dá expansibilidade multimodal (RF13).
 *
 * RNF02: o esquema descreve NOMES de atributos (ex.: "categoria"), nunca valores
 * pessoais. Os valores ficam na VC off-chain.
 */
contract SchemaRegistry is AccessControl {
    struct Schema {
        string issuerDid;
        string name;
        string version;
        string[] attributes;
        uint64 createdAt;
        bool exists;
    }

    // schemaId => esquema
    mapping(bytes32 => Schema) private _schemas;

    event SchemaCreated(bytes32 indexed schemaId, string issuerDid, string name, string version);

    constructor(address roleControl_) AccessControl(roleControl_) {}

    /**
     * @notice Cria um esquema (RF02). Apenas EMISSOR.
     * @return schemaId Identificador determinístico = keccak256(issuerDid, name, version)
     */
    function createSchema(
        string calldata issuerDid,
        string calldata name,
        string calldata version,
        string[] calldata attributes
    ) external onlyRole(Roles.EMISSOR) returns (bytes32 schemaId) {
        require(bytes(name).length > 0, "SchemaRegistry: name vazio");
        require(attributes.length > 0, "SchemaRegistry: sem atributos");

        schemaId = keccak256(abi.encode(issuerDid, name, version));
        require(!_schemas[schemaId].exists, "SchemaRegistry: esquema ja existe");

        Schema storage s = _schemas[schemaId];
        s.issuerDid = issuerDid;
        s.name = name;
        s.version = version;
        s.createdAt = uint64(block.timestamp);
        s.exists = true;
        for (uint256 i = 0; i < attributes.length; i++) {
            s.attributes.push(attributes[i]);
        }

        emit SchemaCreated(schemaId, issuerDid, name, version);
    }

    function exists(bytes32 schemaId) external view returns (bool) {
        return _schemas[schemaId].exists;
    }

    function getSchema(bytes32 schemaId)
        external
        view
        returns (string memory issuerDid, string memory name, string memory version, string[] memory attributes, uint64 createdAt)
    {
        Schema storage s = _schemas[schemaId];
        require(s.exists, "SchemaRegistry: inexistente");
        return (s.issuerDid, s.name, s.version, s.attributes, s.createdAt);
    }

    function computeSchemaId(string calldata issuerDid, string calldata name, string calldata version)
        external
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(issuerDid, name, version));
    }
}
