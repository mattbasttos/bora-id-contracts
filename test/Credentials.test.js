const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("Credenciais e Legado (RF02, RF12, RF13)", function () {
  let rc, issuer, schema, rev, credDef, legacy, audit;
  let trustee, gestor, emissor, estranho;
  const opDid = "did:bora:op:1";

  beforeEach(async () => {
    [trustee, gestor, emissor, estranho] = await ethers.getSigners();
    rc = await (await ethers.getContractFactory("RoleControl")).deploy(trustee.address);
    await rc.waitForDeployment();
    const rcAddr = await rc.getAddress();
    await rc.connect(trustee).assignRole(await rc.GESTOR(), gestor.address);
    await rc.connect(gestor).assignRole(await rc.EMISSOR(), emissor.address);

    issuer = await (await ethers.getContractFactory("IssuerRegistry")).deploy(rcAddr);
    schema = await (await ethers.getContractFactory("SchemaRegistry")).deploy(rcAddr);
    rev = await (await ethers.getContractFactory("RevocationRegistry")).deploy(rcAddr);
    await Promise.all([issuer.waitForDeployment(), schema.waitForDeployment(), rev.waitForDeployment()]);
    credDef = await (await ethers.getContractFactory("CredentialDefinitionRegistry")).deploy(
      rcAddr,
      await schema.getAddress(),
      await rev.getAddress()
    );
    legacy = await (await ethers.getContractFactory("LegacyMappingRegistry")).deploy(rcAddr);
    audit = await (await ethers.getContractFactory("AuditLog")).deploy(rcAddr);
    await Promise.all([credDef.waitForDeployment(), legacy.waitForDeployment(), audit.waitForDeployment()]);
  });

  describe("IssuerRegistry (RF01, RF13)", () => {
    it("só GESTOR/TRUSTEE registra operadora", async () => {
      await expect(
        issuer.connect(estranho).registerIssuer(opDid, "00.000.000/0001-00", 1, ethers.ZeroHash, emissor.address)
      ).to.be.reverted;
    });

    it("registra com bitmask de modais (RF13)", async () => {
      const modes = (await issuer.MODE_BUS()) | (await issuer.MODE_FERRY());
      await issuer.connect(gestor).registerIssuer(opDid, "00.000.000/0001-00", modes, ethers.ZeroHash, emissor.address);
      expect(await issuer.supportsMode(opDid, await issuer.MODE_BUS())).to.equal(true);
      expect(await issuer.supportsMode(opDid, await issuer.MODE_BRT())).to.equal(false);
    });
  });

  describe("SchemaRegistry (RF02)", () => {
    it("só EMISSOR cria esquema", async () => {
      await expect(
        schema.connect(estranho).createSchema(opDid, "X", "1.0", ["a"])
      ).to.be.reverted;
    });

    it("schemaId determinístico", async () => {
      await schema.connect(emissor).createSchema(opDid, "Estudante", "1.0", ["categoria"]);
      const id = await schema.computeSchemaId(opDid, "Estudante", "1.0");
      expect(await schema.exists(id)).to.equal(true);
    });
  });

  describe("CredentialDefinitionRegistry (RF02)", () => {
    it("liga esquema + lista + chave; valida dependências", async () => {
      await schema.connect(emissor).createSchema(opDid, "Estudante", "1.0", ["categoria"]);
      const schemaId = await schema.computeSchemaId(opDid, "Estudante", "1.0");
      const tx = await rev.connect(emissor).createStatusList(opDid, 100);
      const listId = (await tx.wait()).logs
        .map((l) => {
          try {
            return rev.interface.parseLog(l);
          } catch {
            return null;
          }
        })
        .find((p) => p && p.name === "StatusListCreated").args.listId;

      await expect(
        credDef
          .connect(emissor)
          .createCredentialDefinition(opDid, schemaId, listId, ethers.toUtf8Bytes("pubkey"), "tag1")
      ).to.emit(credDef, "CredentialDefinitionCreated");
    });

    it("falha se esquema não existe", async () => {
      const tx = await rev.connect(emissor).createStatusList(opDid, 100);
      const listId = (await tx.wait()).logs
        .map((l) => {
          try {
            return rev.interface.parseLog(l);
          } catch {
            return null;
          }
        })
        .find((p) => p && p.name === "StatusListCreated").args.listId;
      await expect(
        credDef
          .connect(emissor)
          .createCredentialDefinition(opDid, ethers.ZeroHash, listId, ethers.toUtf8Bytes("k"), "t")
      ).to.be.revertedWith("CredDef: esquema inexistente");
    });
  });

  describe("LegacyMappingRegistry (RF12)", () => {
    it("só EMISSOR cria mapeamento; resolve retorna o DID", async () => {
      const h = ethers.keccak256(ethers.toUtf8Bytes("sal+cartao"));
      await expect(legacy.connect(estranho).createMapping(h, "did:bora:x", opDid)).to.be.reverted;
      await legacy.connect(emissor).createMapping(h, "did:bora:x", opDid);
      const r = await legacy.resolve(h);
      expect(r.did).to.equal("did:bora:x");
    });
  });

  describe("AuditLog (RNF11)", () => {
    it("ator com papel registra evento; estranho não", async () => {
      const cat = ethers.keccak256(ethers.toUtf8Bytes("FRAUDE"));
      await expect(audit.connect(emissor).logEvent(cat, ethers.ZeroHash, "x")).to.emit(audit, "AuditEvent");
      await expect(audit.connect(estranho).logEvent(cat, ethers.ZeroHash, "x")).to.be.revertedWith(
        "AuditLog: ator sem papel"
      );
    });
  });
});
