// scripts/demo.js
// Demonstração ponta-a-ponta dos 6 fluxos do Bora.ID (FLOWS.md).
// Mostra a INTEGRAÇÃO entre todos os contratos + a verificação off-chain.
//
// Uso:
//   npx hardhat run scripts/demo.js
//   npx hardhat run scripts/demo.js --network besu

const { ethers } = require("hardhat");

// ----------------------------- helpers de impressão -----------------------------
const line = () => console.log("─".repeat(74));
function section(title) {
  console.log("\n" + "═".repeat(74));
  console.log("  " + title);
  console.log("═".repeat(74));
}
function step(msg) {
  console.log("  ▶ " + msg);
}
function ok(msg) {
  console.log("  ✓ " + msg);
}

const MODE = { BUS: 0, BRT: 1, FERRY: 2, VLT: 3, TRAIN: 4 };
const KIND = { GRATUIDADE: 0, MEIA_PASSAGEM: 1 };
const STATUS = ["VALID", "REVOKED", "SUSPENDED"];

async function main() {
  // --------------------------- Atores (contas) ---------------------------
  const [trustee, gestor, operadoraSigner, validador, passageiro, prefeitura] = await ethers.getSigners();

  section("ATORES");
  console.log(`  TRUSTEE  (rede)        ${trustee.address}`);
  console.log(`  GESTOR   (consórcio)   ${gestor.address}`);
  console.log(`  EMISSOR  (operadora)   ${operadoraSigner.address}`);
  console.log(`  OPERADOR (validador)   ${validador.address}`);
  console.log(`  PASSAGEIRO (wallet)    ${passageiro.address}`);
  console.log(`  PREFEITURA (pagador)   ${prefeitura.address}`);

  // --------------------------- Deploy da stack ---------------------------
  section("DEPLOY DA STACK ON-CHAIN");
  const RoleControl = await ethers.getContractFactory("RoleControl");
  const roleControl = await (await RoleControl.deploy(trustee.address)).waitForDeployment();
  ok("RoleControl (TRUSTEE raiz = deployer)");

  const didRegistry = await (await ethers.getContractFactory("DidRegistry")).deploy();
  await didRegistry.waitForDeployment();
  ok("DidRegistry");

  const rcAddr = await roleControl.getAddress();
  const issuerRegistry = await (await ethers.getContractFactory("IssuerRegistry")).deploy(rcAddr);
  const schemaRegistry = await (await ethers.getContractFactory("SchemaRegistry")).deploy(rcAddr);
  const revocationRegistry = await (await ethers.getContractFactory("RevocationRegistry")).deploy(rcAddr);
  await Promise.all([
    issuerRegistry.waitForDeployment(),
    schemaRegistry.waitForDeployment(),
    revocationRegistry.waitForDeployment(),
  ]);
  const credDefRegistry = await (await ethers.getContractFactory("CredentialDefinitionRegistry")).deploy(
    rcAddr,
    await schemaRegistry.getAddress(),
    await revocationRegistry.getAddress()
  );
  const subsidyManager = await (await ethers.getContractFactory("SubsidyManager")).deploy(rcAddr);
  const auditLog = await (await ethers.getContractFactory("AuditLog")).deploy(rcAddr);
  const legacyRegistry = await (await ethers.getContractFactory("LegacyMappingRegistry")).deploy(rcAddr);
  await Promise.all([
    credDefRegistry.waitForDeployment(),
    subsidyManager.waitForDeployment(),
    auditLog.waitForDeployment(),
    legacyRegistry.waitForDeployment(),
  ]);
  ok("IssuerRegistry, SchemaRegistry, RevocationRegistry");
  ok("CredentialDefinitionRegistry, SubsidyManager, AuditLog, LegacyMappingRegistry");

  // Papéis (resolvidos do contrato)
  const TRUSTEE = await roleControl.TRUSTEE();
  const GESTOR = await roleControl.GESTOR();
  const EMISSOR = await roleControl.EMISSOR();
  const OPERADOR = await roleControl.OPERADOR();

  // DIDs do domínio
  const operadoraDid = "did:bora:operadora:belem-consorcio-001";
  const passageiroDid = "did:bora:passageiro:" + passageiro.address.slice(2, 10).toLowerCase();

  // ============================================================================
  // FLUXO 1 — Onboarding de operadora (RF01, RF11)
  // ============================================================================
  section("FLUXO 1 — Onboarding de operadora (RF01, RF11)");

  step("TRUSTEE concede papel GESTOR ao consórcio");
  await (await roleControl.connect(trustee).assignRole(GESTOR, gestor.address)).wait();
  ok(`GESTOR? ${await roleControl.hasRole(GESTOR, gestor.address)}`);

  step("GESTOR registra a operadora (modais: ônibus + BRT + barca)");
  const modes =
    (await issuerRegistry.MODE_BUS()) | (await issuerRegistry.MODE_BRT()) | (await issuerRegistry.MODE_FERRY());
  const metaHash = ethers.keccak256(ethers.toUtf8Bytes("metadata-operadora-v1"));
  await (
    await issuerRegistry
      .connect(gestor)
      .registerIssuer(operadoraDid, "12.345.678/0001-90", modes, metaHash, operadoraSigner.address)
  ).wait();
  ok(`Operadora ativa? ${await issuerRegistry.isActiveIssuer(operadoraDid)}`);

  step("GESTOR concede papéis EMISSOR e OPERADOR à operadora/validador");
  await (await roleControl.connect(gestor).assignRole(EMISSOR, operadoraSigner.address)).wait();
  await (await roleControl.connect(gestor).assignRole(OPERADOR, validador.address)).wait();
  ok("EMISSOR e OPERADOR concedidos");

  step("EMISSOR cria esquema 'CredencialIdoso' (RF02, RF13)");
  const schemaTx = await schemaRegistry
    .connect(operadoraSigner)
    .createSchema(operadoraDid, "CredencialIdoso", "1.0", ["categoria", "validade"]);
  await schemaTx.wait();
  const schemaId = await schemaRegistry.computeSchemaId(operadoraDid, "CredencialIdoso", "1.0");
  ok(`schemaId = ${schemaId.slice(0, 18)}…`);

  step("EMISSOR cria StatusList (capacidade 1.000.000) — StatusList2021 (RF02, RF03)");
  const listTx = await revocationRegistry.connect(operadoraSigner).createStatusList(operadoraDid, 1_000_000);
  const listRcpt = await listTx.wait();
  const listId = listRcpt.logs
    .map((l) => {
      try {
        return revocationRegistry.interface.parseLog(l);
      } catch {
        return null;
      }
    })
    .find((p) => p && p.name === "StatusListCreated").args.listId;
  ok(`listId = ${listId.slice(0, 18)}…`);

  step("EMISSOR cria a CredentialDefinition (liga esquema + lista + chave pública)");
  // A 'chave pública' da CredDef é o endereço de assinatura de VCs do emissor.
  const issuerVcKey = ethers.getBytes(operadoraSigner.address);
  const credDefTx = await credDefRegistry
    .connect(operadoraSigner)
    .createCredentialDefinition(operadoraDid, schemaId, listId, issuerVcKey, "idoso-2026");
  const credDefRcpt = await credDefTx.wait();
  const credDefId = credDefRcpt.logs
    .map((l) => {
      try {
        return credDefRegistry.interface.parseLog(l);
      } catch {
        return null;
      }
    })
    .find((p) => p && p.name === "CredentialDefinitionCreated").args.credDefId;
  ok(`credDefId = ${credDefId.slice(0, 18)}…`);

  // ============================================================================
  // FLUXO 2 — Emissão de credencial para o passageiro (RF02, RF04, RF05)
  // ============================================================================
  section("FLUXO 2 — Emissão de credencial (RF02, RF04, RF05)");

  step("PASSAGEIRO cria o próprio DID (autossoberania — RF05)");
  // O documento DID fica off-chain; on-chain só o hash + URI.
  const didDocHash = ethers.keccak256(ethers.toUtf8Bytes("did-document-do-passageiro"));
  await (
    await didRegistry
      .connect(passageiro)
      .createDid(passageiroDid, didDocHash, "ipfs://Qm.../did.json")
  ).wait();
  ok(`DID ativo? ${await didRegistry.isActive(passageiroDid)} | controller = passageiro`);

  step("EMISSOR reserva o índice de revogação para a nova credencial");
  const reserveTx = await revocationRegistry.connect(operadoraSigner).reserveIndex(listId);
  const reserveRcpt = await reserveTx.wait();
  const revIndex = reserveRcpt.logs
    .map((l) => {
      try {
        return revocationRegistry.interface.parseLog(l);
      } catch {
        return null;
      }
    })
    .find((p) => p && p.name === "IndexReserved").args.index;
  ok(`revocationIndex = ${revIndex}`);

  step("EMISSOR assina a VC (SD-JWT) OFF-CHAIN — nada disso toca a blockchain (RNF02/RNF03)");
  // Conteúdo da VC: claims + ponteiro de revogação. Apenas o hash é assinado.
  const vcPayload = {
    sub: passageiroDid,
    schemaId,
    credDefId,
    revocationList: listId,
    revocationIndex: Number(revIndex),
    claims: { categoria: "idoso", validade: "2026-12-31" }, // PII fica SÓ aqui, off-chain
  };
  const vcHash = ethers.keccak256(ethers.toUtf8Bytes(JSON.stringify(vcPayload)));
  const vcSignature = await operadoraSigner.signMessage(ethers.getBytes(vcHash));
  ok("VC assinada e entregue à wallet do passageiro (off-chain)");
  console.log(`     vcHash = ${vcHash.slice(0, 18)}…  sig = ${vcSignature.slice(0, 18)}…`);

  // ============================================================================
  // FLUXO 3 — Validação no embarque (RF06, RF07, RNF05/06)
  // ============================================================================
  section("FLUXO 3 — Validação no embarque (RF06, RF07, RNF05/RNF06)");

  step("VALIDADOR verifica a assinatura da VC LOCALMENTE (chave pública em cache)");
  const recovered = ethers.verifyMessage(ethers.getBytes(vcHash), vcSignature);
  const credDef = await credDefRegistry.getCredentialDefinition(credDefId);
  const onchainKeyAddr = ethers.getAddress(ethers.hexlify(credDef.publicKey));
  const sigOk = recovered.toLowerCase() === onchainKeyAddr.toLowerCase();
  ok(`Assinatura confere com a chave da CredDef on-chain? ${sigOk}`);

  step("VALIDADOR consulta status de revogação O(1) (snapshot/on-chain — RNF05 <200ms)");
  let status = await revocationRegistry.getStatus(listId, revIndex);
  ok(`Status = ${STATUS[Number(status)]}`);

  if (sigOk && Number(status) === 0) {
    console.log("\n  🚍  EMBARQUE LIBERADO  (assinatura válida + credencial VALID) — total < 2s\n");
  }

  // ============================================================================
  // FLUXO 5 — Subsídio + rateio (RF09, RF15)  [precede o 4 para reutilizar a VC válida]
  // ============================================================================
  section("FLUXO 5 — Subsídio + rateio (RF09, RF15, RNF08)");

  step("GESTOR cria programa de gratuidade para idosos (tarifa cheia repassada = 440 'centavos')");
  const progTx = await subsidyManager
    .connect(gestor)
    .createProgram("Gratuidade Idoso 2026", KIND.GRATUIDADE, prefeitura.address, 440);
  await progTx.wait();
  const programId = await subsidyManager.programCount();
  ok(`programId = ${programId}`);

  step("VALIDADOR registra 3 embarques elegíveis (anti dupla-contagem por dailyPassengerHash)");
  const dia = "2026-06-24";
  const dailyHash = (did, d) => ethers.keccak256(ethers.toUtf8Bytes(`${did}|${d}|sal-do-dia`));
  // 3 passageiros distintos no mesmo dia
  for (const p of ["passageiroA", "passageiroB", "passageiroC"]) {
    await (
      await subsidyManager
        .connect(validador)
        .recordValidation(programId, operadoraDid, MODE.BUS, dailyHash(p, dia))
    ).wait();
  }
  ok("3 validações registradas");

  step("Tentativa de DUPLA contagem do mesmo passageiro/dia (deve falhar — anti-fraude)");
  try {
    await subsidyManager
      .connect(validador)
      .recordValidation(programId, operadoraDid, MODE.BUS, dailyHash("passageiroA", dia));
    console.log("  ✗ ERRO: dupla contagem não foi barrada!");
  } catch (e) {
    ok("Dupla contagem barrada: " + (e.shortMessage || "revert").replace(/^.*reverted with reason string /, ""));
  }

  step("Fechamento: GESTOR liquida (settle) o rateio por operadora × modal (RF15)");
  const settleTx = await subsidyManager.connect(gestor).settle(programId, operadoraDid, MODE.BUS);
  const settleRcpt = await settleTx.wait();
  const settled = settleRcpt.logs
    .map((l) => {
      try {
        return subsidyManager.interface.parseLog(l);
      } catch {
        return null;
      }
    })
    .find((p) => p && p.name === "Settled").args;
  ok(`Settled → count=${settled.count}  amount=${settled.amount} (3 × 440) → dispara PIX/TED off-chain`);

  // ============================================================================
  // FLUXO 4 — Revogação de credencial fraudulenta (RF03)
  // ============================================================================
  section("FLUXO 4 — Revogação de credencial fraudulenta (RF03)");

  step("EMISSOR detecta fraude e revoga a credencial");
  await (await revocationRegistry.connect(operadoraSigner).revoke(listId, revIndex)).wait();
  status = await revocationRegistry.getStatus(listId, revIndex);
  ok(`Novo status = ${STATUS[Number(status)]}`);

  step("EMISSOR registra o evento no AuditLog (RNF11)");
  await (
    await auditLog
      .connect(operadoraSigner)
      .logEvent(ethers.keccak256(ethers.toUtf8Bytes("FRAUDE")), listId, "credencial revogada por fraude")
  ).wait();
  ok("AuditEvent emitido");

  step("EMISSOR publica novo snapshot assinado (cache offline — RF07/RNF09)");
  const snapHash = ethers.keccak256(ethers.toUtf8Bytes("snapshot-bitmap-v2"));
  await (
    await revocationRegistry.connect(operadoraSigner).updateSnapshot(listId, snapHash, "ipfs://Qm.../snap-v2")
  ).wait();
  ok("snapshotHash ancorado on-chain — validadores baixam no próximo poll");

  step("Reembarque após revogação → bloqueado");
  status = await revocationRegistry.getStatus(listId, revIndex);
  if (Number(status) !== 0) console.log("\n  ⛔  EMBARQUE NEGADO (credencial REVOKED)\n");

  // ============================================================================
  // FLUXO 6 — Migração de cartão legado (RF12)
  // ============================================================================
  section("FLUXO 6 — Migração de cartão legado (RF12)");

  step("OPERADORA computa hash salgado do cartão legado OFF-CHAIN (nº nunca vai em claro — RNF02)");
  const legacyHash = ethers.keccak256(ethers.toUtf8Bytes("sal-operadora-xyz" + "0046931558"));
  ok(`legacyIdHash = ${legacyHash.slice(0, 18)}…`);

  step("EMISSOR registra o mapeamento cartão→DID");
  await (
    await legacyRegistry.connect(operadoraSigner).createMapping(legacyHash, passageiroDid, operadoraDid)
  ).wait();
  const resolved = await legacyRegistry.resolve(legacyHash);
  ok(`Resolve(legacyHash) → did = ${resolved.did}`);

  // ============================================================================
  // RESUMO
  // ============================================================================
  section("RESUMO DA EXECUÇÃO");
  console.log("  Fluxo 1  Onboarding operadora ............. OK (RF01, RF11)");
  console.log("  Fluxo 2  Emissão de credencial ........... OK (RF02, RF04, RF05)");
  console.log("  Fluxo 3  Validação no embarque ........... OK (RF06, RF07)");
  console.log("  Fluxo 4  Revogação + auditoria ........... OK (RF03)");
  console.log("  Fluxo 5  Subsídio + rateio ............... OK (RF09, RF15)");
  console.log("  Fluxo 6  Migração de cartão legado ....... OK (RF12)");
  line();
  console.log("  Sem PII on-chain · verificação off-chain · status O(1) · LGPD by design");
  line();
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
