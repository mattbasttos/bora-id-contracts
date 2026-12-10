// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {IDidRegistry} from "../interfaces/IDidRegistry.sol";

/**
 * @title DidRegistry
 * @notice Âncora on-chain de DIDs `did:bora:...` (RF04, RF05).
 *
 * Princípio (RNF02 / RNF03 — Privacy by Design):
 *   - Nenhum dado pessoal é gravado. Apenas o controller (endereço),
 *     o HASH do documento DID e uma URI de resolução (IPFS/HTTPS).
 *   - Somente o `controller` pode atualizar/desativar (autossoberania — RF05).
 *   - `deactivateDid` materializa o "direito ao esquecimento" (LGPD — RNF12):
 *     o ponteiro deixa de resolver, e o documento off-chain é descartado.
 *
 * É independente: qualquer wallet pode criar seu DID sem permissão prévia.
 */
contract DidRegistry is IDidRegistry {
    struct DidRecord {
        address controller;
        bytes32 documentHash;
        string docUri;
        bool active;
        uint64 created;
        uint64 updated;
        uint32 versionId;
    }

    // keccak256(did) => registro
    mapping(bytes32 => DidRecord) private _dids;

    modifier onlyController(string calldata did) {
        bytes32 key = keccak256(bytes(did));
        require(_dids[key].controller != address(0), "DidRegistry: DID inexistente");
        require(_dids[key].controller == msg.sender, "DidRegistry: apenas o controller");
        _;
    }

    /// @inheritdoc IDidRegistry
    function createDid(string calldata did, bytes32 documentHash, string calldata docUri) external {
        require(bytes(did).length > 0, "DidRegistry: did vazio");
        bytes32 key = keccak256(bytes(did));
        require(_dids[key].controller == address(0), "DidRegistry: DID ja existe");

        _dids[key] = DidRecord({
            controller: msg.sender,
            documentHash: documentHash,
            docUri: docUri,
            active: true,
            created: uint64(block.timestamp),
            updated: uint64(block.timestamp),
            versionId: 1
        });

        emit DidCreated(did, msg.sender, documentHash);
    }

    /// @inheritdoc IDidRegistry
    function updateDid(string calldata did, bytes32 documentHash, string calldata docUri)
        external
        onlyController(did)
    {
        bytes32 key = keccak256(bytes(did));
        DidRecord storage rec = _dids[key];
        require(rec.active, "DidRegistry: DID desativado");

        rec.documentHash = documentHash;
        rec.docUri = docUri;
        rec.updated = uint64(block.timestamp);
        rec.versionId += 1;

        emit DidUpdated(did, msg.sender, documentHash, rec.versionId);
    }

    /// @inheritdoc IDidRegistry
    function deactivateDid(string calldata did) external onlyController(did) {
        bytes32 key = keccak256(bytes(did));
        DidRecord storage rec = _dids[key];
        rec.active = false;
        rec.documentHash = bytes32(0);
        rec.docUri = "";
        rec.updated = uint64(block.timestamp);

        emit DidDeactivated(did, msg.sender);
    }

    /// @inheritdoc IDidRegistry
    function isActive(string calldata did) external view returns (bool) {
        return _dids[keccak256(bytes(did))].active;
    }

    /// @inheritdoc IDidRegistry
    function controllerOf(string calldata did) external view returns (address) {
        return _dids[keccak256(bytes(did))].controller;
    }

    /// @notice Resolução completa do registro on-chain (o documento fica off-chain via docUri).
    function resolveDid(string calldata did)
        external
        view
        returns (
            address controller,
            bytes32 documentHash,
            string memory docUri,
            bool active,
            uint32 versionId,
            uint64 created,
            uint64 updated
        )
    {
        DidRecord storage rec = _dids[keccak256(bytes(did))];
        require(rec.controller != address(0), "DidRegistry: DID inexistente");
        return (rec.controller, rec.documentHash, rec.docUri, rec.active, rec.versionId, rec.created, rec.updated);
    }
}
