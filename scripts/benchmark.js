// scripts/benchmark.js
// ─────────────────────────────────────────────────────────────────────────────
// BENCHMARK DE DESEMPENHO DA REDE — custo (gas), vazão e latência
//
// Mede o desempenho dos contratos Bora.ID e projeta o comportamento numa rede
// Hyperledger Besu real a partir do gas medido (RNF05, RNF06, RNF08).
//
// Parâmetros (variáveis de ambiente — é aqui que se controla "repetições"):
//   BENCH_VALIDATIONS=200        nº de recordValidation no teste de carga
//   BENCH_RESERVE=100            nº de reserveIndex (emissão de credenciais)
//   BENCH_BATCH=1,10,100,500     tamanhos de lote para batchRevoke
//   BENCH_READS=2000             nº de leituras getStatus (latência)
//   BESU_BLOCK_GAS=16000000      gas por bloco assumido na projeção Besu
//   BESU_BLOCK_TIME_S=2          tempo de bloco (s) assumido na projeção Besu
//
// Exemplos:
//   npm run benchmark
//   BENCH_VALIDATIONS=1000 BENCH_BATCH=1,50,500,1000 npm run benchmark
//
// Saídas: tabela no terminal + benchmark/results.json
// ─────────────────────────────────────────────────────────────────────────────

const { ethers, network } = require("hardhat");
const fs = require("fs");
const path = require("path");

const N_VAL = parseInt(process.env.BENCH_VALIDATIONS || "200", 10);
const N_RES = parseInt(process.env.BENCH_RESERVE || "100", 10);
const BATCHES = (process.env.BENCH_BATCH || "1,10,100,500").split(",").map((s) => parseInt(s.trim(), 10));
const N_READS = parseInt(process.env.BENCH_READS || "2000", 10);
const BLOCK_GAS = parseInt(process.env.BESU_BLOCK_GAS || "16000000", 10);
const BLOCK_TIME = parseFloat(process.env.BESU_BLOCK_TIME_S || "2");

const KIND = { GRATUIDADE: 0, MEIA_PASSAGEM: 1 };
const MODE_BUS = 0;

function fmt(n) {
  return Number(n).toLocaleString("pt-BR");
}
function hr() {
  return Number(process.hrtime.bigint());
}

// Projeta vazão numa rede Besu a partir do gas por transação
function projetar(gasPorTx) {
  const txPorBloco = Math.floor(BLOCK_GAS / gasPorTx);
  const txPorSeg = txPorBloco / BLOCK_TIME;
  return { txPorBloco, txPorMin: Math.floor(txPorSeg * 60) };
}

async function deployStack(trustee) {
  const roleControl = await (await ethers.getContractFactory("RoleControl")).deploy(trustee.address);
  await roleControl.waitForDeployment();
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

async function gasOf(txPromise) {
  const tx = await txPromise;
  const rcpt = await tx.wait();
  return Number(rcpt.gasUsed);
}

async function main() {
  const signers = await ethers.getSigners();
  const [trustee, gestor, operadora, validador, prefeitura] = signers;
  const c = await deployStack(trustee);

  const GESTOR = await c.roleControl.GESTOR();
  const EMISSOR = await c.roleControl.EMISSOR();
  const OPERADOR = await c.roleControl.OPERADOR();
  const opDid = "did:bora:operadora:bench";

  console.log("\n" + "═".repeat(72));
  console.log("  BENCHMARK Bora.ID — rede:", network.name);
  console.log(`  parâmetros: validações=${N_VAL} reservas=${N_RES} lotes=[${BATCHES}] leituras=${N_READS}`);
  console.log(`  projeção Besu: bloco=${fmt(BLOCK_GAS)} gas · tempo de bloco=${BLOCK_TIME}s`);
  console.log("═".repeat(72));

  // ── 1) Custo (gas) das operações unitárias ──────────────────────────────
  const gas = {};
  gas["RoleControl.assignRole"] = await gasOf(c.roleControl.connect(trustee).assignRole(GESTOR, gestor.address));
  await c.roleControl.connect(gestor).assignRole(EMISSOR, operadora.address);
  await c.roleControl.connect(gestor).assignRole(OPERADOR, validador.address);
  const modes = (await c.issuerRegistry.MODE_BUS()) | (await c.issuerRegistry.MODE_BRT());
  gas["IssuerRegistry.registerIssuer"] = await gasOf(c.issuerRegistry.connect(gestor).registerIssuer(opDid, "00.000.000/0001-00", modes, ethers.ZeroHash, operadora.address));
  gas["DidRegistry.createDid"] = await gasOf(c.didRegistry.connect(validador).createDid("did:bora:pax:bench", ethers.keccak256(ethers.toUtf8Bytes("d")), "ipfs://x"));
  gas["SchemaRegistry.createSchema"] = await gasOf(c.schemaRegistry.connect(operadora).createSchema(opDid, "Idoso", "1.0", ["categoria", "validade"]));
  const schemaId = await c.schemaRegistry.computeSchemaId(opDid, "Idoso", "1.0");
  let listId;
  {
    const tx = await c.revocationRegistry.connect(operadora).createStatusList(opDid, 5_000_000);
    const rcpt = await tx.wait();
    gas["RevocationRegistry.createStatusList"] = Number(rcpt.gasUsed);
    listId = rcpt.logs.map((l) => { try { return c.revocationRegistry.interface.parseLog(l); } catch { return null; } }).find((p) => p && p.name === "StatusListCreated").args.listId;
  }
  gas["CredDef.createCredentialDefinition"] = await gasOf(c.credDefRegistry.connect(operadora).createCredentialDefinition(opDid, schemaId, listId, ethers.getBytes(operadora.address), "bench"));
  gas["RevocationRegistry.reserveIndex"] = await gasOf(c.revocationRegistry.connect(operadora).reserveIndex(listId));
  gas["RevocationRegistry.revoke"] = await gasOf(c.revocationRegistry.connect(operadora).revoke(listId, 100));
  gas["RevocationRegistry.suspend"] = await gasOf(c.revocationRegistry.connect(operadora).suspend(listId, 101));
  gas["RevocationRegistry.updateSnapshot"] = await gasOf(c.revocationRegistry.connect(operadora).updateSnapshot(listId, ethers.keccak256(ethers.toUtf8Bytes("s")), "ipfs://s"));
  gas["SubsidyManager.createProgram"] = await gasOf(c.subsidyManager.connect(gestor).createProgram("Gratuidade Idoso", KIND.GRATUIDADE, prefeitura.address, 440));
  const programId = await c.subsidyManager.programCount();
  gas["SubsidyManager.recordValidation"] = await gasOf(c.subsidyManager.connect(validador).recordValidation(programId, opDid, MODE_BUS, ethers.keccak256(ethers.toUtf8Bytes("p0"))));
  gas["SubsidyManager.settle"] = await gasOf(c.subsidyManager.connect(gestor).settle(programId, opDid, MODE_BUS));
  gas["AuditLog.logEvent"] = await gasOf(c.auditLog.connect(operadora).logEvent(ethers.keccak256(ethers.toUtf8Bytes("FRAUDE")), listId, "x"));
  gas["LegacyMapping.createMapping"] = await gasOf(c.legacyRegistry.connect(operadora).createMapping(ethers.keccak256(ethers.toUtf8Bytes("h")), "did:bora:pax:bench", opDid));

  console.log("\n  CUSTO POR OPERAÇÃO (gas) + projeção de vazão na Besu");
  console.log("  " + "─".repeat(70));
  console.log("  " + "operação".padEnd(38) + "gas".padStart(10) + "tx/bloco".padStart(10) + "tx/min".padStart(12));
  console.log("  " + "─".repeat(70));
  const gasRows = [];
  for (const [op, g] of Object.entries(gas)) {
    const p = projetar(g);
    gasRows.push({ operacao: op, gas: g, txPorBloco: p.txPorBloco, txPorMin: p.txPorMin });
    console.log("  " + op.padEnd(38) + fmt(g).padStart(10) + fmt(p.txPorBloco).padStart(10) + fmt(p.txPorMin).padStart(12));
  }

  // ── 2) Vazão local (EVM in-process) ─────────────────────────────────────
  // Reserva
  let t0 = hr();
  for (let i = 0; i < N_RES; i++) await (await c.revocationRegistry.connect(operadora).reserveIndex(listId)).wait();
  let dtRes = (hr() - t0) / 1e9;
  // Validações
  t0 = hr();
  for (let i = 0; i < N_VAL; i++) {
    await (await c.subsidyManager.connect(validador).recordValidation(programId, opDid, MODE_BUS, ethers.keccak256(ethers.toUtf8Bytes("vp" + i)))).wait();
  }
  let dtVal = (hr() - t0) / 1e9;

  console.log("\n  VAZÃO LOCAL (processamento EVM in-process — não é a rede real)");
  console.log("  " + "─".repeat(70));
  console.log(`  reserveIndex     ${N_RES} tx em ${dtRes.toFixed(2)}s  →  ${(N_RES / dtRes).toFixed(0)} tx/s`);
  console.log(`  recordValidation ${N_VAL} tx em ${dtVal.toFixed(2)}s  →  ${(N_VAL / dtVal).toFixed(0)} tx/s`);

  // ── 3) batchRevoke: escala de gas por tamanho de lote ───────────────────
  console.log("\n  batchRevoke — gas por tamanho de lote (RNF08)");
  console.log("  " + "─".repeat(70));
  console.log("  " + "lote".padStart(8) + "gas total".padStart(14) + "gas/item".padStart(12));
  console.log("  " + "─".repeat(70));
  const batchRows = [];
  let baseIdx = 200000;
  for (const size of BATCHES) {
    const indices = Array.from({ length: size }, (_, i) => baseIdx + i);
    baseIdx += size + 10;
    const g = await gasOf(c.revocationRegistry.connect(operadora).batchRevoke(listId, indices));
    const perItem = Math.round(g / size);
    batchRows.push({ lote: size, gasTotal: g, gasPorItem: perItem });
    console.log("  " + fmt(size).padStart(8) + fmt(g).padStart(14) + fmt(perItem).padStart(12));
  }

  // ── 4) Latência de leitura getStatus (O(1) — RNF05) ─────────────────────
  // índice baixo vs altíssimo: o custo deve ser idêntico (bitmap O(1))
  await c.revocationRegistry.connect(operadora).revoke(listId, 5);
  await c.revocationRegistry.connect(operadora).revoke(listId, 4_999_999);
  t0 = hr();
  for (let i = 0; i < N_READS; i++) await c.revocationRegistry.getStatus(listId, i % 2 === 0 ? 5 : 4_999_999);
  const dtRead = (hr() - t0) / 1e9;
  const msPorLeitura = (dtRead / N_READS) * 1000;

  console.log("\n  LATÊNCIA DE LEITURA getStatus (RNF05 < 200ms)");
  console.log("  " + "─".repeat(70));
  console.log(`  ${fmt(N_READS)} leituras (índices 5 e 4.999.999) em ${dtRead.toFixed(2)}s`);
  console.log(`  média por leitura: ${msPorLeitura.toFixed(4)} ms  (status O(1) — independe do índice)`);

  // ── 5) Veredito RNF08 (1.000 validações/min) ────────────────────────────
  const projVal = projetar(gas["SubsidyManager.recordValidation"]);
  console.log("\n  VEREDITO RNF08 — meta: 1.000 validações/min");
  console.log("  " + "─".repeat(70));
  console.log(`  recordValidation: ${fmt(gas["SubsidyManager.recordValidation"])} gas`);
  console.log(`  capacidade projetada na Besu: ${fmt(projVal.txPorMin)} validações/min`);
  console.log(`  resultado: ${projVal.txPorMin >= 1000 ? "ATENDE (folga " + Math.round(projVal.txPorMin / 1000) + "x)" : "NÃO ATENDE"}`);
  console.log("  obs.: a maioria dos embarques NÃO gera transação (só consulta O(1)).");

  // ── salva JSON ──────────────────────────────────────────────────────────
  const results = {
    generatedAt: new Date().toISOString(),
    network: network.name,
    params: { N_VAL, N_RES, BATCHES, N_READS, BLOCK_GAS, BLOCK_TIME },
    gasPorOperacao: gasRows,
    vazaoLocal: { reserveIndexTxPorS: Math.round(N_RES / dtRes), recordValidationTxPorS: Math.round(N_VAL / dtVal) },
    batchRevoke: batchRows,
    leitura: { nReads: N_READS, msPorLeitura: Number(msPorLeitura.toFixed(4)) },
    rnf08: { gasRecordValidation: gas["SubsidyManager.recordValidation"], validacoesPorMinProjetadas: projVal.txPorMin, atende: projVal.txPorMin >= 1000 },
  };
  const outDir = path.join(__dirname, "..", "benchmark");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "results.json"), JSON.stringify(results, null, 2));
  fs.writeFileSync(
    path.join(outDir, "data.js"),
    "// Gerado por scripts/benchmark.js — não editar à mão.\nwindow.BORA_BENCH = " + JSON.stringify(results, null, 2) + ";\n"
  );
  console.log("\n  resultados salvos em benchmark/results.json + benchmark/data.js");
  console.log("  Abra benchmark/index.html no navegador para ver os gráficos.\n");
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
