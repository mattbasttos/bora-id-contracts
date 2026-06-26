// scripts/indexer.js
// ─────────────────────────────────────────────────────────────────────────────
// INDEXADOR DE EVENTOS — "C4. Monitoramento" (RF10 / RF14)
//
// Lê os eventos emitidos por todos os contratos, agrega em indicadores
// operacionais (RF10) e gera o relatório consumível pelo painel (RF14).
//
// O CENÁRIO (operadoras, programas, modais, volumes) vem de
// scripts/scenario.config.js — edite lá, não aqui. Veja docs/CUSTOMIZACAO.md.
// ─────────────────────────────────────────────────────────────────────────────

const { ethers, network } = require("hardhat");
const fs = require("fs");
const path = require("path");
const CFG = require("./scenario.config.js");

const MODE_INDEX = { BUS: 0, BRT: 1, FERRY: 2, VLT: 3, TRAIN: 4 };
const MODE_LABEL = ["Ônibus", "BRT", "Barca", "VLT", "Trem"];
const KIND_INDEX = { GRATUIDADE: 0, MEIA_PASSAGEM: 1 };
const KIND_LABEL = ["Gratuidade", "Meia-passagem"];

function brl(c) {
  return "R$ " + (Number(c) / 100).toFixed(2).replace(".", ",");
}
function safeParse(contract, log) {
  try { return contract.interface.parseLog(log); } catch { return null; }
}

async function deployStack(trustee) {
  const RoleControl = await ethers.getContractFactory("RoleControl");
  const roleControl = await (await RoleControl.deploy(trustee.address)).waitForDeployment();
  const a = await roleControl.getAddress();
  const didRegistry = await (await ethers.getContractFactory("DidRegistry")).deploy();
  const issuerRegistry = await (await ethers.getContractFactory("IssuerRegistry")).deploy(a);
  const schemaRegistry = await (await ethers.getContractFactory("SchemaRegistry")).deploy(a);
  const revocationRegistry = await (await ethers.getContractFactory("RevocationRegistry")).deploy(a);
  await Promise.all([didRegistry, issuerRegistry, schemaRegistry, revocationRegistry].map((c) => c.waitForDeployment()));
  const credDefRegistry = await (await ethers.getContractFactory("CredentialDefinitionRegistry")).deploy(a, await schemaRegistry.getAddress(), await revocationRegistry.getAddress());
  const subsidyManager = await (await ethers.getContractFactory("SubsidyManager")).deploy(a);
  const auditLog = await (await ethers.getContractFactory("AuditLog")).deploy(a);
  const legacyRegistry = await (await ethers.getContractFactory("LegacyMappingRegistry")).deploy(a);
  await Promise.all([credDefRegistry, subsidyManager, auditLog, legacyRegistry].map((c) => c.waitForDeployment()));
  return { roleControl, didRegistry, issuerRegistry, schemaRegistry, revocationRegistry, credDefRegistry, subsidyManager, auditLog, legacyRegistry };
}

async function seedScenario(c, signers) {
  const trustee = signers[0];
  const gestor = signers[1];
  const validador = signers[18];
  const prefeitura = signers[19];

  const GESTOR = await c.roleControl.GESTOR();
  const EMISSOR = await c.roleControl.EMISSOR();
  const OPERADOR = await c.roleControl.OPERADOR();
  await (await c.roleControl.connect(trustee).assignRole(GESTOR, gestor.address)).wait();
  await (await c.roleControl.connect(gestor).assignRole(OPERADOR, validador.address)).wait();

  const MODE_BIT = {
    BUS: await c.issuerRegistry.MODE_BUS(),
    BRT: await c.issuerRegistry.MODE_BRT(),
    FERRY: await c.issuerRegistry.MODE_FERRY(),
    VLT: await c.issuerRegistry.MODE_VLT(),
    TRAIN: await c.issuerRegistry.MODE_TRAIN(),
  };

  const opByDid = {};
  for (const op of CFG.operadoras) {
    const signer = signers[op.signerIndex];
    op._signer = signer;
    opByDid[op.did] = op;
    let modesMask = 0n;
    for (const m of op.modais) modesMask |= MODE_BIT[m];
    await (await c.issuerRegistry.connect(gestor).registerIssuer(op.did, op.cnpj, modesMask, ethers.keccak256(ethers.toUtf8Bytes(op.nome)), signer.address)).wait();
    await (await c.roleControl.connect(gestor).assignRole(EMISSOR, signer.address)).wait();
    await (await c.schemaRegistry.connect(signer).createSchema(op.did, "CredencialEstudante", "1.0", ["categoria", "validade"])).wait();
    await (await c.schemaRegistry.connect(signer).createSchema(op.did, "CredencialIdoso", "1.0", ["categoria", "validade"])).wait();
    const schemaId = await c.schemaRegistry.computeSchemaId(op.did, "CredencialEstudante", "1.0");
    const t = await c.revocationRegistry.connect(signer).createStatusList(op.did, 1_000_000);
    const listId = (await t.wait()).logs.map((l) => safeParse(c.revocationRegistry, l)).find((p) => p && p.name === "StatusListCreated").args.listId;
    await (await c.credDefRegistry.connect(signer).createCredentialDefinition(op.did, schemaId, listId, ethers.getBytes(signer.address), "belem-2026")).wait();
    op._listId = listId;
  }

  for (const [did, n] of Object.entries(CFG.volumes.credenciaisPorOperadora)) {
    const op = opByDid[did];
    for (let i = 0; i < n; i++) await (await c.revocationRegistry.connect(op._signer).reserveIndex(op._listId)).wait();
  }

  for (let i = 0; i < CFG.volumes.passageiros; i++) {
    const did = `did:bora:passageiro:${i.toString().padStart(4, "0")}`;
    await (await c.didRegistry.connect(validador).createDid(did, ethers.keccak256(ethers.toUtf8Bytes(did)), "ipfs://x")).wait();
  }

  const progIdByName = {};
  for (const p of CFG.programas) {
    const kind = KIND_INDEX[p.tipo];
    const repasse = p.repasse != null ? p.repasse : (p.tipo === "MEIA_PASSAGEM" ? Math.floor(CFG.tarifaCheia / 2) : CFG.tarifaCheia);
    await (await c.subsidyManager.connect(gestor).createProgram(p.nome, kind, prefeitura.address, repasse)).wait();
    progIdByName[p.nome] = Number(await c.subsidyManager.programCount());
  }

  let counter = 0;
  for (const v of CFG.volumes.validacoes) {
    const pid = progIdByName[v.programa];
    const mode = MODE_INDEX[v.modal];
    for (let i = 0; i < v.quantidade; i++) {
      const dh = ethers.keccak256(ethers.toUtf8Bytes(`pax-${counter++}|2026-06-${20 + (i % 5)}|${pid}`));
      await (await c.subsidyManager.connect(validador).recordValidation(pid, v.operadora, mode, dh)).wait();
    }
  }

  const op0 = CFG.operadoras[0];
  if (CFG.volumes.revogarIndices && CFG.volumes.revogarIndices.length) {
    await (await c.revocationRegistry.connect(op0._signer).batchRevoke(op0._listId, CFG.volumes.revogarIndices)).wait();
  }
  for (const idx of CFG.volumes.suspenderIndices || []) {
    await (await c.revocationRegistry.connect(op0._signer).suspend(op0._listId, idx)).wait();
  }
  const cat = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
  const catNames = {};
  for (const a of CFG.volumes.auditoria || []) {
    catNames[cat(a.categoria)] = a.categoria;
    const signer = a.categoria === "EMISSOR" ? gestor : op0._signer;
    await (await c.auditLog.connect(signer).logEvent(cat(a.categoria), op0._listId, a.detalhe)).wait();
  }
  for (const op of CFG.operadoras) {
    await (await c.revocationRegistry.connect(op._signer).updateSnapshot(op._listId, ethers.keccak256(ethers.toUtf8Bytes("snap-" + op.nome)), "ipfs://snap")).wait();
  }

  for (let i = 0; i < CFG.volumes.cartoesLegados; i++) {
    const h = ethers.keccak256(ethers.toUtf8Bytes(`sal-belem|cartao-${1000 + i}`));
    await (await c.legacyRegistry.connect(op0._signer).createMapping(h, `did:bora:passageiro:${i.toString().padStart(4, "0")}`, op0.did)).wait();
  }

  for (const s of CFG.volumes.liquidar || []) {
    const pid = progIdByName[s.programa];
    await (await c.subsidyManager.connect(gestor).settle(pid, s.operadora, MODE_INDEX[s.modal])).wait();
  }

  const opHashToName = {};
  for (const op of CFG.operadoras) opHashToName[ethers.keccak256(ethers.toUtf8Bytes(op.did))] = op.nome;
  const programsMeta = {};
  for (const p of CFG.programas) programsMeta[progIdByName[p.nome]] = { nome: p.nome, tipo: p.tipo };
  return { opHashToName, programsMeta, catHashToName: catNames };
}

async function indexEvents(c, ctx) {
  const Q = (contract, name) => contract.queryFilter(contract.filters[name](), 0, "latest");
  const issuerRegistered = await Q(c.issuerRegistry, "IssuerRegistered");
  const didCreated = await Q(c.didRegistry, "DidCreated");
  const didDeactivated = await Q(c.didRegistry, "DidDeactivated");
  const schemaCreated = await Q(c.schemaRegistry, "SchemaCreated");
  const credDefCreated = await Q(c.credDefRegistry, "CredentialDefinitionCreated");
  const indexReserved = await Q(c.revocationRegistry, "IndexReserved");
  const statusChanged = await Q(c.revocationRegistry, "StatusChanged");
  const snapshotUpdated = await Q(c.revocationRegistry, "SnapshotUpdated");
  const validationRecorded = await Q(c.subsidyManager, "ValidationRecorded");
  const settled = await Q(c.subsidyManager, "Settled");
  const auditEvents = await Q(c.auditLog, "AuditEvent");
  const mappingCreated = await Q(c.legacyRegistry, "MappingCreated");

  const statusMap = new Map();
  for (const ev of statusChanged) statusMap.set(`${ev.args.listId}-${ev.args.index}`, Number(ev.args.status));
  let revoked = 0, suspended = 0;
  for (const s of statusMap.values()) { if (s === 1) revoked++; else if (s === 2) suspended++; }
  const emitidas = indexReserved.length;
  const validas = emitidas - revoked - suspended;

  const valByMode = Array(MODE_LABEL.length).fill(0);
  for (const ev of validationRecorded) valByMode[Number(ev.args.mode)]++;

  const settlementByOperator = {};
  const settlementRows = [];
  const byKind = { GRATUIDADE: 0, MEIA_PASSAGEM: 0 };
  let totalLiquidado = 0;
  for (const ev of settled) {
    const opName = ctx.opHashToName[ev.args.operatorDidHash] || ev.args.operatorDidHash.slice(0, 10);
    const meta = ctx.programsMeta[Number(ev.args.programId)] || { nome: `#${ev.args.programId}`, tipo: "GRATUIDADE" };
    const amount = Number(ev.args.amount), count = Number(ev.args.count);
    settlementByOperator[opName] = (settlementByOperator[opName] || 0) + amount;
    byKind[meta.tipo] = (byKind[meta.tipo] || 0) + amount;
    totalLiquidado += amount;
    settlementRows.push({ programa: meta.nome, tipo: KIND_LABEL[KIND_INDEX[meta.tipo]], operadora: opName, modal: MODE_LABEL[Number(ev.args.mode)], validacoes: count, valor: amount });
  }

  const recordedByKey = {}, settledByKey = {};
  for (const ev of validationRecorded) { const k = `${ev.args.programId}|${ev.args.operatorDidHash}|${ev.args.mode}`; recordedByKey[k] = (recordedByKey[k] || 0) + 1; }
  for (const ev of settled) { const k = `${ev.args.programId}|${ev.args.operatorDidHash}|${ev.args.mode}`; settledByKey[k] = (settledByKey[k] || 0) + Number(ev.args.count); }
  const pendentes = [];
  for (const [k, rec] of Object.entries(recordedByKey)) {
    const set = settledByKey[k] || 0;
    if (rec > set) {
      const [pid, opHash, mode] = k.split("|");
      const meta = ctx.programsMeta[Number(pid)] || { nome: `#${pid}` };
      pendentes.push({ programa: meta.nome, operadora: ctx.opHashToName[opHash] || opHash.slice(0, 10), modal: MODE_LABEL[Number(mode)], validacoes: rec - set });
    }
  }

  const auditRows = auditEvents.map((ev) => ({ categoria: ctx.catHashToName[ev.args.category] || ev.args.category.slice(0, 10), detalhe: ev.args.detail, timestamp: Number(ev.args.timestamp) })).reverse();

  return {
    generatedAt: new Date().toISOString(),
    network: network.name,
    kpis: {
      emissores: issuerRegistered.length,
      dids: didCreated.length - didDeactivated.length,
      esquemas: schemaCreated.length,
      credDefs: credDefCreated.length,
      credenciaisEmitidas: emitidas,
      credenciaisValidas: validas,
      credenciaisRevogadas: revoked,
      credenciaisSuspensas: suspended,
      validacoes: validationRecorded.length,
      liquidacoes: settled.length,
      totalLiquidado,
      totalGratuidade: byKind.GRATUIDADE,
      totalMeiaPassagem: byKind.MEIA_PASSAGEM,
      eventosAuditoria: auditEvents.length,
      snapshots: snapshotUpdated.length,
      mapeamentosLegado: mappingCreated.length,
    },
    statusDistribution: { VALID: validas, REVOKED: revoked, SUSPENDED: suspended },
    validationsByMode: MODE_LABEL.map((label, i) => ({ label, value: valByMode[i] })).filter((x) => x.value > 0),
    settlementByOperator: Object.entries(settlementByOperator).map(([operadora, valor]) => ({ operadora, valor })),
    settlementByKind: [
      { tipo: "Gratuidade (idoso)", valor: byKind.GRATUIDADE },
      { tipo: "Meia-passagem (estudante)", valor: byKind.MEIA_PASSAGEM },
    ].filter((x) => x.valor > 0),
    settlementRows,
    pendentes,
    auditRows,
  };
}

function printTextDashboard(d) {
  const k = d.kpis;
  console.log("\n" + "═".repeat(70));
  console.log("  DASHBOARD OPERACIONAL Bora.ID — indicadores (RF10) / relatório (RF14)");
  console.log("  rede:", d.network, "| gerado:", d.generatedAt);
  console.log("═".repeat(70));
  console.log("\n  INDICADORES PRINCIPAIS");
  console.log(`    Emissores ativos ......... ${k.emissores}`);
  console.log(`    DIDs registrados ......... ${k.dids}`);
  console.log(`    Esquemas / CredDefs ...... ${k.esquemas} / ${k.credDefs}`);
  console.log(`    Credenciais emitidas ..... ${k.credenciaisEmitidas} (VALID ${k.credenciaisValidas} REVOKED ${k.credenciaisRevogadas} SUSP ${k.credenciaisSuspensas})`);
  console.log(`    Validações registradas ... ${k.validacoes}`);
  console.log(`    Total repassado .......... ${brl(k.totalLiquidado)}`);
  console.log(`       Gratuidade (idoso) .... ${brl(k.totalGratuidade)}`);
  console.log(`       Meia-passagem (estud.). ${brl(k.totalMeiaPassagem)}`);
  console.log(`    Mapeamentos legados ...... ${k.mapeamentosLegado}`);
  console.log("\n  VALIDAÇÕES POR MODAL");
  const maxMode = Math.max(...d.validationsByMode.map((x) => x.value), 1);
  for (const m of d.validationsByMode) {
    const n = Math.round((m.value / maxMode) * 30);
    console.log(`    ${m.label.padEnd(8)} ${"█".repeat(n)}${"░".repeat(30 - n)} ${m.value}`);
  }
  console.log("\n  REPASSE POR OPERADORA");
  for (const o of d.settlementByOperator) console.log(`    ${o.operadora.padEnd(24)} ${brl(o.valor)}`);
  if (d.pendentes.length) {
    console.log("\n  PENDENTES DE LIQUIDAÇÃO");
    for (const p of d.pendentes) console.log(`    ${p.programa} · ${p.operadora} · ${p.modal}: ${p.validacoes} validações`);
  }
  console.log("\n  AUDITORIA (recente)");
  for (const a of d.auditRows) console.log(`    [${a.categoria}] ${a.detalhe}`);
  console.log("\n" + "═".repeat(70) + "\n");
}

async function main() {
  const signers = await ethers.getSigners();
  const c = await deployStack(signers[0]);
  console.log("Stack publicada. Populando cenário (scripts/scenario.config.js)…");
  const ctx = await seedScenario(c, signers);
  console.log("Indexando eventos on-chain…");
  const data = await indexEvents(c, ctx);
  printTextDashboard(data);
  const outDir = path.join(__dirname, "..", "dashboard");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "data.js"), "// Gerado por scripts/indexer.js — NÃO editar à mão.\nwindow.BORA_DASHBOARD = " + JSON.stringify(data, null, 2) + ";\n");
  console.log("Dados salvos em dashboard/data.js — abra dashboard/index.html no navegador.");
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
