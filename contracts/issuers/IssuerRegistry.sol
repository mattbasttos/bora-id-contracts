// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {AccessControl} from "../auth/AccessControl.sol";
import {Roles} from "../libraries/Roles.sol";

/**
 * @title IssuerRegistry
 * @notice Cadastro de operadoras emissoras (RF01, RF11, RF13).
 *
 * - Registro restrito a GESTOR/TRUSTEE.
 * - `transportModes` é bitmask de modais (RF13): ônibus, metrô, BRT, VLT, trem, barca...
 * - CNPJ pode ir on-chain: é informação pública por lei (ARCHITECTURE.md §4).
 *   CPF/RG/nome jamais (RNF02).
 */
contract IssuerRegistry is AccessControl {
    enum Status {
        NONE,
        ACTIVE,
        SUSPENDED,
        REVOKED
    }

    // Bits de modais (RF13). Belém: ônibus, BRT, barca. VLT/Trem = expansão.
    // Belém NÃO possui metrô. Para um novo modal, adicione um novo bit ao final.
    uint256 public constant MODE_BUS = 1 << 0;
    uint256 public constant MODE_BRT = 1 << 1;
    uint256 public constant MODE_FERRY = 1 << 2;
    uint256 public constant MODE_VLT = 1 << 3;
    uint256 public constant MODE_TRAIN = 1 << 4;

    struct Issuer {
        string did; // did:bora:operadora:...
        string cnpj; // público por lei
        uint256 transportModes; // bitmask RF13
        bytes32 metadataHash; // hash de metadados off-chain
        address controller; // quem opera a emissora
        Status status;
        uint64 registeredAt;
    }

    // keccak256(did) => emissor
    mapping(bytes32 => Issuer) private _issuers;
    bytes32[] private _issuerKeys;

    event IssuerRegistered(string did, string cnpj, address indexed controller, uint256 transportModes);
    event IssuerStatusChanged(string did, Status oldStatus, Status newStatus);
    event IssuerMetadataUpdated(string did, bytes32 metadataHash);
    event IssuerControllerChanged(string did, address indexed oldController, address indexed newController);

    constructor(address roleControl_) AccessControl(roleControl_) {}

    /// @notice Registra uma nova operadora emissora (RF01). Apenas GESTOR/TRUSTEE.
    function registerIssuer(
        string calldata did,
        string calldata cnpj,
        uint256 transportModes,
        bytes32 metadataHash,
        address controller
    ) external onlyAnyRole(Roles.GESTOR, Roles.TRUSTEE) {
        require(bytes(did).length > 0, "IssuerRegistry: did vazio");
        require(controller != address(0), "IssuerRegistry: controller zero");
        bytes32 key = keccak256(bytes(did));
        require(_issuers[key].status == Status.NONE, "IssuerRegistry: ja registrado");

        _issuers[key] = Issuer({
            did: did,
            cnpj: cnpj,
            transportModes: transportModes,
            metadataHash: metadataHash,
            controller: controller,
            status: Status.ACTIVE,
            registeredAt: uint64(block.timestamp)
        });
        _issuerKeys.push(key);

        emit IssuerRegistered(did, cnpj, controller, transportModes);
    }

    /// @notice Atualiza o hash de metadados. Controller da emissora ou GESTOR.
    function updateMetadata(string calldata did, bytes32 metadataHash) external {
        bytes32 key = keccak256(bytes(did));
        Issuer storage iss = _issuers[key];
        require(iss.status != Status.NONE, "IssuerRegistry: inexistente");
        require(
            msg.sender == iss.controller || _hasRole(Roles.GESTOR, msg.sender),
            "IssuerRegistry: sem permissao"
        );
        iss.metadataHash = metadataHash;
        emit IssuerMetadataUpdated(did, metadataHash);
    }

    /// @notice Altera o status da emissora (RF01). Apenas GESTOR/TRUSTEE.
    function setStatus(string calldata did, Status newStatus)
        external
        onlyAnyRole(Roles.GESTOR, Roles.TRUSTEE)
    {
        require(newStatus != Status.NONE, "IssuerRegistry: status invalido");
        bytes32 key = keccak256(bytes(did));
        Issuer storage iss = _issuers[key];
        require(iss.status != Status.NONE, "IssuerRegistry: inexistente");
        Status old = iss.status;
        iss.status = newStatus;
        emit IssuerStatusChanged(did, old, newStatus);
    }

    /// @notice Troca o endereço controlador da emissora. Controller atual ou GESTOR.
    function changeController(string calldata did, address newController) external {
        require(newController != address(0), "IssuerRegistry: controller zero");
        bytes32 key = keccak256(bytes(did));
        Issuer storage iss = _issuers[key];
        require(iss.status != Status.NONE, "IssuerRegistry: inexistente");
        require(
            msg.sender == iss.controller || _hasRole(Roles.GESTOR, msg.sender),
            "IssuerRegistry: sem permissao"
        );
        address old = iss.controller;
        iss.controller = newController;
        emit IssuerControllerChanged(did, old, newController);
    }

    // ----------------------------- Leitura -----------------------------

    function getIssuer(string calldata did)
        external
        view
        returns (
            string memory cnpj,
            uint256 transportModes,
            bytes32 metadataHash,
            address controller,
            Status status,
            uint64 registeredAt
        )
    {
        Issuer storage iss = _issuers[keccak256(bytes(did))];
        require(iss.status != Status.NONE, "IssuerRegistry: inexistente");
        return (iss.cnpj, iss.transportModes, iss.metadataHash, iss.controller, iss.status, iss.registeredAt);
    }

    function isActiveIssuer(string calldata did) external view returns (bool) {
        return _issuers[keccak256(bytes(did))].status == Status.ACTIVE;
    }

    function supportsMode(string calldata did, uint256 modeBit) external view returns (bool) {
        return (_issuers[keccak256(bytes(did))].transportModes & modeBit) != 0;
    }

    function totalIssuers() external view returns (uint256) {
        return _issuerKeys.length;
    }
}
