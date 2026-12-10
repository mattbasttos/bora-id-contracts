// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {AccessControl} from "../auth/AccessControl.sol";
import {IRevocationRegistry} from "../interfaces/IRevocationRegistry.sol";
import {Roles} from "../libraries/Roles.sol";

/**
 * @title RevocationRegistry
 * @notice Status de revogação no modelo StatusList2021 em bitmap on-chain
 *         (RF03, RF06, RF07, RF08, RNF05, RNF06, RNF09).
 *
 * Decisão de design (ARCHITECTURE.md §4):
 *   - Bitmap on-chain suporta milhões de credenciais sem explodir storage.
 *   - Consulta de status é O(1) -> atende <200ms (RNF05) e <2s no embarque (RNF06).
 *   - `updateSnapshot` ancora o hash de um snapshot assinado off-chain; o validador
 *     baixa o snapshot e opera offline confiando no hash (RF07, RNF09).
 *
 * Estados: VALID (0), REVOKED, SUSPENDED. Usamos dois bitmaps independentes
 * (revogado / suspenso) com 256 entradas por slot.
 */
contract RevocationRegistry is AccessControl, IRevocationRegistry {
    struct StatusList {
        string issuerDid;
        uint256 capacity;
        uint256 nextIndex; // próximo índice livre (RF02 — alocação)
        bytes32 snapshotHash; // hash do snapshot assinado off-chain
        string snapshotUri; // IPFS/HTTPS do snapshot
        uint64 snapshotUpdatedAt;
        bool exists;
    }

    // listId => lista
    mapping(bytes32 => StatusList) public lists;
    // listId => slot (index/256) => bits de revogação
    mapping(bytes32 => mapping(uint256 => uint256)) private _revokedBits;
    // listId => slot => bits de suspensão
    mapping(bytes32 => mapping(uint256 => uint256)) private _suspendedBits;

    event StatusListCreated(bytes32 indexed listId, string issuerDid, uint256 capacity);
    event IndexReserved(bytes32 indexed listId, uint256 index);
    event StatusChanged(bytes32 indexed listId, uint256 indexed index, CredentialStatus status);
    event SnapshotUpdated(bytes32 indexed listId, bytes32 snapshotHash, string uri, uint64 timestamp);

    constructor(address roleControl_) AccessControl(roleControl_) {}

    /**
     * @notice Cria uma lista de status para um emissor (RF02). Apenas EMISSOR.
     * @return listId = keccak256(issuerDid, capacity, block.timestamp, nextNonce)
     */
    function createStatusList(string calldata issuerDid, uint256 capacity)
        external
        onlyRole(Roles.EMISSOR)
        returns (bytes32 listId)
    {
        require(capacity > 0, "Revocation: capacity zero");
        listId = keccak256(abi.encode(issuerDid, capacity, block.timestamp, msg.sender));
        require(!lists[listId].exists, "Revocation: colisao de id");

        lists[listId] = StatusList({
            issuerDid: issuerDid,
            capacity: capacity,
            nextIndex: 0,
            snapshotHash: bytes32(0),
            snapshotUri: "",
            snapshotUpdatedAt: 0,
            exists: true
        });

        emit StatusListCreated(listId, issuerDid, capacity);
    }

    /// @notice Reserva o próximo índice de revogação ao emitir uma credencial (RF02). Apenas EMISSOR.
    function reserveIndex(bytes32 listId) external onlyRole(Roles.EMISSOR) returns (uint256 index) {
        StatusList storage list = lists[listId];
        require(list.exists, "Revocation: lista inexistente");
        require(list.nextIndex < list.capacity, "Revocation: lista cheia");
        index = list.nextIndex;
        list.nextIndex = index + 1;
        emit IndexReserved(listId, index);
    }

    /// @notice Revoga uma credencial (RF03). Apenas EMISSOR.
    function revoke(bytes32 listId, uint256 index) public onlyRole(Roles.EMISSOR) {
        _checkBounds(listId, index);
        (uint256 slot, uint256 bit) = _pos(index);
        _revokedBits[listId][slot] |= (1 << bit);
        // revogação é definitiva: limpa eventual suspensão
        _suspendedBits[listId][slot] &= ~(1 << bit);
        emit StatusChanged(listId, index, CredentialStatus.REVOKED);
    }

    /// @notice Revoga em lote (RNF08). Apenas EMISSOR.
    function batchRevoke(bytes32 listId, uint256[] calldata indices) external onlyRole(Roles.EMISSOR) {
        for (uint256 i = 0; i < indices.length; i++) {
            revoke(listId, indices[i]);
        }
    }

    /// @notice Suspende temporariamente (RF03). Apenas EMISSOR.
    function suspend(bytes32 listId, uint256 index) external onlyRole(Roles.EMISSOR) {
        _checkBounds(listId, index);
        (uint256 slot, uint256 bit) = _pos(index);
        require((_revokedBits[listId][slot] & (1 << bit)) == 0, "Revocation: ja revogada");
        _suspendedBits[listId][slot] |= (1 << bit);
        emit StatusChanged(listId, index, CredentialStatus.SUSPENDED);
    }

    /// @notice Remove suspensão (RF03). Apenas EMISSOR.
    function unsuspend(bytes32 listId, uint256 index) external onlyRole(Roles.EMISSOR) {
        _checkBounds(listId, index);
        (uint256 slot, uint256 bit) = _pos(index);
        require((_revokedBits[listId][slot] & (1 << bit)) == 0, "Revocation: revogada e definitiva");
        _suspendedBits[listId][slot] &= ~(1 << bit);
        emit StatusChanged(listId, index, CredentialStatus.VALID);
    }

    /// @notice Ancora o hash de um snapshot assinado off-chain (RF07, RNF09). Apenas EMISSOR.
    function updateSnapshot(bytes32 listId, bytes32 snapshotHash, string calldata uri)
        external
        onlyRole(Roles.EMISSOR)
    {
        StatusList storage list = lists[listId];
        require(list.exists, "Revocation: lista inexistente");
        list.snapshotHash = snapshotHash;
        list.snapshotUri = uri;
        list.snapshotUpdatedAt = uint64(block.timestamp);
        emit SnapshotUpdated(listId, snapshotHash, uri, uint64(block.timestamp));
    }

    // ----------------------------- Leitura O(1) -----------------------------

    /// @inheritdoc IRevocationRegistry
    function getStatus(bytes32 listId, uint256 index) external view returns (CredentialStatus) {
        require(lists[listId].exists, "Revocation: lista inexistente");
        (uint256 slot, uint256 bit) = _pos(index);
        if ((_revokedBits[listId][slot] & (1 << bit)) != 0) {
            return CredentialStatus.REVOKED;
        }
        if ((_suspendedBits[listId][slot] & (1 << bit)) != 0) {
            return CredentialStatus.SUSPENDED;
        }
        return CredentialStatus.VALID;
    }

    /// @notice Lê um slot inteiro (256 entradas) — usado para montar snapshots (RF07).
    function getBitmapSlot(bytes32 listId, uint256 slot)
        external
        view
        returns (uint256 revokedBits, uint256 suspendedBits)
    {
        return (_revokedBits[listId][slot], _suspendedBits[listId][slot]);
    }

    function listExists(bytes32 listId) external view returns (bool) {
        return lists[listId].exists;
    }

    function getSnapshot(bytes32 listId)
        external
        view
        returns (bytes32 snapshotHash, string memory uri, uint64 updatedAt)
    {
        StatusList storage list = lists[listId];
        return (list.snapshotHash, list.snapshotUri, list.snapshotUpdatedAt);
    }

    // ----------------------------- Internos -----------------------------

    function _pos(uint256 index) private pure returns (uint256 slot, uint256 bit) {
        slot = index >> 8; // index / 256
        bit = index & 255; // index % 256
    }

    function _checkBounds(bytes32 listId, uint256 index) private view {
        StatusList storage list = lists[listId];
        require(list.exists, "Revocation: lista inexistente");
        require(index < list.capacity, "Revocation: index fora do limite");
    }
}
