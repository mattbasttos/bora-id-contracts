const { expect } = require("chai");
const { ethers } = require("hardhat");

// Testes de DESEMPENHO com asserções (guard de regressão de gas e O(1)).
// Os tetos têm folga sobre os valores medidos no benchmark; se uma mudança
// futura encarecer uma operação além do teto, o teste falha.
describe("Desempenho — gas e complexidade (RNF05, RNF06, RNF08)", function () {
  let rc, rev, sub, did, issuer, schema, credDef, legacy, audit;
  let trustee, gestor, operadora, validador, prefeitura;
  let listId, programId;
  const opDid = "did:bora:operadora:perf";
  const MODE_BUS = 0;
  const KIND_GRATUIDADE = 0;

  async function gasOf(txPromise) {
    const rcpt = await (await txPromise).wait();
    return Number(rcpt.gasUsed);
  }

  before(async () => {
    [trustee, gestor, operadora, validador, prefeitura] = await ethers.getSigners();
    rc = await (await ethers.getContractFactory("RoleControl")).deploy(trustee.address);
    await rc.waitForDeployment();
    const a = await rc.getAddress();
    await rc.connect(trustee).assignRole(await rc.GESTOR(), gestor.address);
    await rc.connect(gestor).assignRole(await rc.EMISSOR(), operadora.address);
    await rc.connect(gestor).assignRole(await rc.OPERADOR(), validador.address);

    did = await (await ethers.getContractFactory("DidRegistry")).deploy();
    issuer = await (await ethers.getContractFactory("IssuerRegistry")).deploy(a);
    schema = await (await ethers.getContractFactory("SchemaRegistry")).deploy(a);
    rev = await (await ethers.getContractFactory("RevocationRegistry")).deploy(a);
    await Promise.all([did, issuer, schema, rev].map((c) => c.waitForDeployment()));
    credDef = await (await ethers.getContractFactory("CredentialDefinitionRegistry")).deploy(a, await schema.getAddress(), await rev.getAddress());
    sub = await (await ethers.getContractFactory("SubsidyManager")).deploy(a);
    audit = await (await ethers.getContractFactory("AuditLog")).deploy(a);
    legacy = await (await ethers.getContractFactory("LegacyMappingRegistry")).deploy(a);
    await Promise.all([credDef, sub, audit, legacy].map((c) => c.waitForDeployment()));

    const t = await rev.connect(operadora).createStatusList(opDid, 5_000_000);
    listId = (await t.wait()).logs.map((l) => { try { return rev.interface.parseLog(l); } catch { return null; } }).find((p) => p && p.name === "StatusListCreated").args.listId;
    await sub.connect(gestor).createProgram("Gratuidade Idoso", KIND_GRATUIDADE, prefeitura.address, 440);
    programId = await sub.programCount();
  });

  it("recordValidation custa menos que 120k gas", async () => {
    const g = await gasOf(sub.connect(validador).recordValidation(programId, opDid, MODE_BUS, ethers.keccak256(ethers.toUtf8Bytes("pp1"))));
    expect(g).to.be.lessThan(120_000);
  });

  it("settle custa menos que 100k gas", async () => {
    const g = await gasOf(sub.connect(gestor).settle(programId, opDid, MODE_BUS));
    expect(g).to.be.lessThan(100_000);
  });

  it("revoke é O(1): gas em índice baixo ≈ índice altíssimo (Δ < 5k)", async () => {
    const gLow = await gasOf(rev.connect(operadora).revoke(listId, 7));
    const gHigh = await gasOf(rev.connect(operadora).revoke(listId, 4_888_888));
    expect(Math.abs(gLow - gHigh)).to.be.lessThan(5_000);
  });

  it("getStatus é O(1): estimativa de gas quase idêntica (Δ só do calldata)", async () => {
    const eLow = Number(await rev.getStatus.estimateGas(listId, 10));
    const eHigh = Number(await rev.getStatus.estimateGas(listId, 4_777_777));
    // A execução é O(1); a diferença mínima vem do custo de calldata do número
    // maior (mais bytes não-zero), não da lógica do bitmap.
    expect(Math.abs(eLow - eHigh)).to.be.lessThan(200);
  });

  it("batchRevoke dilui o custo: gas/item do lote << revoke avulso", async () => {
    const avulso = await gasOf(rev.connect(operadora).revoke(listId, 1000));
    const indices = Array.from({ length: 20 }, (_, i) => 2000 + i);
    const lote = await gasOf(rev.connect(operadora).batchRevoke(listId, indices));
    const porItem = lote / indices.length;
    expect(porItem).to.be.lessThan(avulso); // lote é mais barato por credencial
  });

  it("reserveIndex (emissão) custa menos que 90k gas", async () => {
    const g = await gasOf(rev.connect(operadora).reserveIndex(listId));
    expect(g).to.be.lessThan(90_000);
  });

  it("carga: 100 validações sequenciais sem erro", async () => {
    for (let i = 0; i < 100; i++) {
      await rev; // no-op para manter await encadeado legível
      await (await sub.connect(validador).recordValidation(programId, opDid, MODE_BUS, ethers.keccak256(ethers.toUtf8Bytes("load" + i)))).wait();
    }
    const c = await sub.getCount(programId, opDid, MODE_BUS);
    expect(c.recorded).to.be.greaterThanOrEqual(100);
  });
});
