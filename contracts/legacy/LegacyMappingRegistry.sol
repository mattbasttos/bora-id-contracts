// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {AccessControl} from "../auth/AccessControl.sol";
import {Roles} from "../libraries/Roles.sol";

/**
 * @title LegacyMappingRegistry
 * @notice Bridge para sistemas legados de bilhetagem (RF12).
 *
 * Mapeia o cartão legado (Bilhete Único etc.) -> DID Bora.ID, sem expor o
 * número do cartão. O índice é sempre `legacyIdHash = keccak256(sal_op + numCartao)`
 * computado OFF-CHAIN pela operadora (RNF02): a cadeia nunca vê o número em claro.
 */
contract LegacyMappingRegistry is AccessControl {
    struct LegacyMapping {
        string did; // did:bora:... do usuário
        string operatorDid; // operadora responsável pela migração
        uint64 createdAt;
        bool exists;
    }

    // legacyIdHash => mapeamento
    mapping(bytes32 => LegacyMapping) private _mappings;
    uint256 public totalMappings;

    event MappingCreated(bytes32 indexed legacyIdHash, string did, string operatorDid);

    constructor(address roleControl_) AccessControl(roleControl_) {}

    /// @notice Cria um mapeamento legado -> DID (RF12). Apenas EMISSOR.
    function createMapping(bytes32 legacyIdHash, string calldata did, string calldata operatorDid)
        external
        onlyRole(Roles.EMISSOR)
    {
        require(legacyIdHash != bytes32(0), "Legacy: hash zero");
        require(bytes(did).length > 0, "Legacy: did vazio");
        require(!_mappings[legacyIdHash].exists, "Legacy: mapeamento ja existe");

        _mappings[legacyIdHash] = LegacyMapping({
            did: did,
            operatorDid: operatorDid,
            createdAt: uint64(block.timestamp),
            exists: true
        });
        totalMappings += 1;

        emit MappingCreated(legacyIdHash, did, operatorDid);
    }

    function resolve(bytes32 legacyIdHash)
        external
        view
        returns (string memory did, string memory operatorDid, uint64 createdAt)
    {
        LegacyMapping storage m = _mappings[legacyIdHash];
        require(m.exists, "Legacy: inexistente");
        return (m.did, m.operatorDid, m.createdAt);
    }

    function exists(bytes32 legacyIdHash) external view returns (bool) {
        return _mappings[legacyIdHash].exists;
    }
}
