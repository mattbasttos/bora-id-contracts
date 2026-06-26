const { expect } = require("chai");
const { ethers } = require("hardhat");

// Teste de INTEGRAÇÃO: reproduz os 6 fluxos do FLOWS.md e a verificação off-chain.
describe("Integração ponta-a-ponta — Bora.ID (FLOWS 1-6)", function () {
  let rc, did, issuer, schema, rev, credDef, sub, audit, legacy;
  let trustee, gestor, operadora, validador, passageiro, prefeitura;
  let TRUSTEE, GESTOR, EMISSOR, OPERADOR;

  const opDid = "did:bora:operadora:001";
  const paxDid = "did:bora:passageiro:001";
  const MODE_BUS = 0;

  before(async () => {
    [trustee, gestor, operadora, validador, passageiro, prefeitura] = await ethers.getSigners();

    rc = await (await ethers.getContractFactory("RoleControl")).deploy(trustee.address);
    await rc.waitForDeployment();
    const a = await rc.getAddress();
    TRUSTEE = await rc.TRUSTEE();
    GESTOR = await rc.GESTOR();
    EMISSOR = await rc.EMISSOR();
    OPERADOR = await rc.OPERADOR();

    did = await (await ethers.getContractFactory("DidRegistry")).deploy();
    issuer = await (await ethers.getContractFactory("IssuerRegistry")).deploy(a);
    schema = await (await ethers.getContractFactory("SchemaRegistry")).deploy(a);
    rev = await (await ethers.getContractFactory("RevocationRegistry")).deploy(a);
    await Promise.all([did, issuer, schema, rev].map((c) => c.waitForDeployment()));
    credDef = await (await ethers.getContractFactory("CredentialDefinitionRegistry")).deploy(
      a,
      await schema.getAddress(),
      await rev.getAddress()
    );
    sub = await (await ethers.getContractFactory("SubsidyManager")).deploy(a);
    audit = await (await ethers.getContractFactory("AuditLog")).deploy(a);
    legacy = await (await ethers.getContractFactory("LegacyMappingRegistry")).deploy(a);
    await Promise.all([credDef, sub, audit, legacy].map((c) => c.waitForDeployment()));
  });

  let schemaId, listId, credDefId, revIndex, vcHash, vcSig, programId;

  it("Fluxo 1 — onboarding da operadora", async () => {
    await rc.connect(trustee).assignRole(GESTOR, gestor.address);
    const modes = (await issuer.MODE_BUS()) | (await issuer.MODE_BRT());
    await issuer
      .connect(gestor)
      .registerIssuer(opDid, "12.345.678/0001-90", modes, ethers.ZeroHash, operadora.address);
    await rc.connect(gestor).assignRole(EMISSOR, operadora.address);
    await rc.connect(gestor).assignRole(OPERADOR, validador.address);

    await schema.connect(operadora).createSchema(opDid, "Estudante", "1.0", ["categoria"]);
    schemaId = await schema.computeSchemaId(opDid, "Estudante", "1.0");

    const t = await rev.connect(operadora).createStatusList(opDid, 1_000_000);
    listId = (await t.wait()).logs
      .map((l) => {
        try {
          return rev.interface.parseLog(l);
        } catch {
          return null;
        }
      })
      .find((p) => p && p.name === "StatusListCreated").args.listId;

    const c = await credDef
      .connect(operadora)
      .createCredentialDefinition(opDid, schemaId, listId, ethers.getBytes(operadora.address), "estudante");
    credDefId = (await c.wait()).logs
      .map((l) => {
        try {
          return credDef.interface.parseLog(l);
        } catch {
          return null;
        }
      })
      .find((p) => p && p.name === "CredentialDefinitionCreated").args.credDefId;

    expect(await issuer.isActiveIssuer(opDid)).to.equal(true);
    expect(await credDef.exists(credDefId)).to.equal(true);
  });

  it("Fluxo 2 — emissão de credencial (DID + índice + VC assinada off-chain)", async () => {
    await did.connect(passageiro).createDid(paxDid, ethers.keccak256(ethers.toUtf8Bytes("docpax")), "ipfs://pax");
    expect(await did.controllerOf(paxDid)).to.equal(passageiro.address);

    revIndex = await rev.connect(operadora).reserveIndex.staticCall(listId);
    await rev.connect(operadora).reserveIndex(listId);

    const payload = JSON.stringify({ sub: paxDid, listId, index: Number(revIndex), cat: "estudante" });
    vcHash = ethers.keccak256(ethers.toUtf8Bytes(payload));
    vcSig = await operadora.signMessage(ethers.getBytes(vcHash));
    expect(revIndex).to.equal(0);
  });

  it("Fluxo 3 — validação no embarque (assinatura local + status O(1))", async () => {
    const recovered = ethers.verifyMessage(ethers.getBytes(vcHash), vcSig);
    const cd = await credDef.getCredentialDefinition(credDefId);
    const keyAddr = ethers.getAddress(ethers.hexlify(cd.publicKey));
    expect(recovered.toLowerCase()).to.equal(keyAddr.toLowerCase()); // assinatura confere

    const status = await rev.getStatus(listId, revIndex);
    expect(status).to.equal(0); // VALID -> embarque liberado
  });

  it("Fluxo 5 — subsídio + rateio", async () => {
    await sub.connect(gestor).createProgram("Gratuidade Idoso", 0, prefeitura.address, 440); // kind 0 = GRATUIDADE
    programId = await sub.programCount();
    const dh = (s) => ethers.keccak256(ethers.toUtf8Bytes(s + "|2026-06-24"));
    for (const p of ["a", "b", "c"]) {
      await sub.connect(validador).recordValidation(programId, opDid, MODE_BUS, dh(p));
    }
    const r = await sub.connect(gestor).settle.staticCall(programId, opDid, MODE_BUS);
    expect(r.count).to.equal(3);
    expect(r.amount).to.equal(1320);
    await sub.connect(gestor).settle(programId, opDid, MODE_BUS);
  });

  it("Fluxo 4 — revogação bloqueia reembarque", async () => {
    await rev.connect(operadora).revoke(listId, revIndex);
    await audit
      .connect(operadora)
      .logEvent(ethers.keccak256(ethers.toUtf8Bytes("FRAUDE")), listId, "revogada");
    await rev.connect(operadora).updateSnapshot(listId, ethers.keccak256(ethers.toUtf8Bytes("snap2")), "ipfs://s2");
    expect(await rev.getStatus(listId, revIndex)).to.equal(1); // REVOKED
  });

  it("Fluxo 6 — migração de cartão legado", async () => {
    const h = ethers.keccak256(ethers.toUtf8Bytes("sal-op" + "0046931558"));
    await legacy.connect(operadora).createMapping(h, paxDid, opDid);
    expect((await legacy.resolve(h)).did).to.equal(paxDid);
  });

  it("Privacidade: nenhuma chamada gravou PII (verificação conceitual)", async () => {
    // Garante que o DID existe (caso o teste rode isolado via --grep)
    if (!(await did.isActive(paxDid))) {
      await did.connect(passageiro).createDid(paxDid, ethers.keccak256(ethers.toUtf8Bytes("docpax")), "ipfs://pax");
    }
    // Tudo que está on-chain são hashes/DIDs/status. Os 'claims' (categoria, validade etc.)
    // só existem no payload da VC (JSON off-chain), que nunca foi enviado a nenhum contrato.
    const rec = await did.resolveDid(paxDid);
    expect(rec.documentHash).to.not.equal(ethers.ZeroHash); // hash, não documento
    expect(typeof rec.docUri).to.equal("string");           // URI off-chain, não conteúdo
    expect(rec.docUri).to.include("ipfs://");               // confirma armazenamento off-chain
  });
});
