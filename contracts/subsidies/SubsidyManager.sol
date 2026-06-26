// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {AccessControl} from "../auth/AccessControl.sol";
import {Roles} from "../libraries/Roles.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title SubsidyManager
 * @notice Gratuidades, subsídios e rateio inteligente (RF09, RF15, RNF08).
 *
 * Modelo (ARCHITECTURE.md §3.5):
 *   - GESTOR cria um programa com tarifa unitária e pagador (ex.: Prefeitura).
 *   - OPERADOR (validador) chama recordValidation quando há credencial elegível.
 *   - `dailyPassengerHash` rotaciona a cada 00:00 e impede dupla contagem no dia
 *     (anti-fraude) sem persistir a identidade do passageiro (RNF02).
 *   - GESTOR chama settle() por (programa × operadora × modal) para gerar o rateio.
 *
 * Não há token nativo: `Settled` dispara o pagamento real off-chain (PIX/TED).
 */
contract SubsidyManager is AccessControl, ReentrancyGuard {
    // Modais suportados pela plataforma (RF13). Belém usa BUS, BRT e FERRY (barca).
    // VLT e TRAIN ficam como modais de expansão futura. Belém NÃO possui metrô.
    // Para adicionar um novo modal: acrescente um item AO FINAL deste enum (não
    // reordene os existentes — os índices ficam gravados nos eventos já emitidos).
    enum TransportMode {
        BUS, // 0 - ônibus
        BRT, // 1 - BRT / corredores
        FERRY, // 2 - barca / hidroviário
        VLT, // 3 - (expansão)
        TRAIN // 4 - (expansão)
    }

    // Tipo de benefício (RF09). Em Belém: idoso = GRATUIDADE (paga 0),
    // estudante = MEIA_PASSAGEM (paga metade). O valor repassado por validação
    // é sempre `unitFare`: na gratuidade = tarifa cheia; na meia = metade da tarifa.
    enum SubsidyKind {
        GRATUIDADE,
        MEIA_PASSAGEM
    }

    struct Program {
        string name;
        SubsidyKind kind; // gratuidade ou meia-passagem
        address payer; // quem custeia (ex.: Prefeitura)
        uint256 unitFare; // valor repassado por validação (em centavos)
        bool active;
        uint64 createdAt;
        bool exists;
    }

    // programId sequencial
    uint256 public programCount;
    mapping(uint256 => Program) public programs;

    // programId => operatorDidHash => mode => contagem registrada
    mapping(uint256 => mapping(bytes32 => mapping(uint8 => uint256))) public validationCount;
    // programId => operatorDidHash => mode => já liquidado
    mapping(uint256 => mapping(bytes32 => mapping(uint8 => uint256))) public settledCount;
    // anti-fraude: programId => dailyPassengerHash => usado hoje?
    mapping(uint256 => mapping(bytes32 => bool)) public usedDailyHash;

    event ProgramCreated(
        uint256 indexed programId,
        string name,
        SubsidyKind kind,
        address indexed payer,
        uint256 unitFare
    );
    event ProgramStatusChanged(uint256 indexed programId, bool active);
    event ValidationRecorded(
        uint256 indexed programId,
        bytes32 indexed operatorDidHash,
        TransportMode mode,
        uint256 newCount
    );
    event Settled(
        uint256 indexed programId,
        bytes32 indexed operatorDidHash,
        TransportMode mode,
        uint256 count,
        uint256 amount
    );

    constructor(address roleControl_) AccessControl(roleControl_) {}

    /// @notice Cria um programa de subsídio (RF09). Apenas GESTOR/TRUSTEE.
    /// @param kind GRATUIDADE (repassa tarifa cheia) ou MEIA_PASSAGEM (repassa metade).
    /// @param unitFare valor repassado por validação, em centavos.
    function createProgram(string calldata name, SubsidyKind kind, address payer, uint256 unitFare)
        external
        onlyAnyRole(Roles.GESTOR, Roles.TRUSTEE)
        returns (uint256 programId)
    {
        require(payer != address(0), "Subsidy: payer zero");
        require(unitFare > 0, "Subsidy: tarifa zero");

        programId = ++programCount;
        programs[programId] = Program({
            name: name,
            kind: kind,
            payer: payer,
            unitFare: unitFare,
            active: true,
            createdAt: uint64(block.timestamp),
            exists: true
        });

        emit ProgramCreated(programId, name, kind, payer, unitFare);
    }

    /// @notice Ativa/desativa um programa. Apenas GESTOR/TRUSTEE.
    function setProgramActive(uint256 programId, bool active)
        external
        onlyAnyRole(Roles.GESTOR, Roles.TRUSTEE)
    {
        require(programs[programId].exists, "Subsidy: programa inexistente");
        programs[programId].active = active;
        emit ProgramStatusChanged(programId, active);
    }

    /**
     * @notice Registra uma validação elegível a subsídio (RF09). Apenas OPERADOR.
     * @param dailyPassengerHash hash rotativo do passageiro no dia (anti dupla-contagem).
     */
    function recordValidation(
        uint256 programId,
        string calldata operatorDid,
        TransportMode mode,
        bytes32 dailyPassengerHash
    ) external onlyRole(Roles.OPERADOR) {
        Program storage p = programs[programId];
        require(p.exists && p.active, "Subsidy: programa inativo");
        require(!usedDailyHash[programId][dailyPassengerHash], "Subsidy: ja contabilizado hoje");

        usedDailyHash[programId][dailyPassengerHash] = true;
        bytes32 opHash = keccak256(bytes(operatorDid));
        uint256 newCount = ++validationCount[programId][opHash][uint8(mode)];

        emit ValidationRecorded(programId, opHash, mode, newCount);
    }

    /**
     * @notice Liquida o período por (programa × operadora × modal) (RF15). Apenas GESTOR/TRUSTEE.
     * @return amount valor a repassar = (registrado - liquidado) * tarifa
     * @return count quantidade de validações liquidadas nesta chamada
     */
    function settle(uint256 programId, string calldata operatorDid, TransportMode mode)
        external
        nonReentrant
        onlyAnyRole(Roles.GESTOR, Roles.TRUSTEE)
        returns (uint256 amount, uint256 count)
    {
        Program storage p = programs[programId];
        require(p.exists, "Subsidy: programa inexistente");

        bytes32 opHash = keccak256(bytes(operatorDid));
        uint8 m = uint8(mode);

        uint256 recorded = validationCount[programId][opHash][m];
        uint256 already = settledCount[programId][opHash][m];
        require(recorded > already, "Subsidy: nada a liquidar");

        count = recorded - already;
        amount = count * p.unitFare;
        settledCount[programId][opHash][m] = recorded;

        emit Settled(programId, opHash, mode, count, amount);
    }

    // ----------------------------- Leitura -----------------------------

    function pendingCount(uint256 programId, string calldata operatorDid, TransportMode mode)
        external
        view
        returns (uint256)
    {
        bytes32 opHash = keccak256(bytes(operatorDid));
        uint8 m = uint8(mode);
        return validationCount[programId][opHash][m] - settledCount[programId][opHash][m];
    }

    function getCount(uint256 programId, string calldata operatorDid, TransportMode mode)
        external
        view
        returns (uint256 recorded, uint256 settled)
    {
        bytes32 opHash = keccak256(bytes(operatorDid));
        uint8 m = uint8(mode);
        return (validationCount[programId][opHash][m], settledCount[programId][opHash][m]);
    }
}
