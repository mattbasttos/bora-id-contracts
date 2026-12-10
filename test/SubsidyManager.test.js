const { expect } = require("chai");
const { ethers } = require("hardhat");

const MODE = { BUS: 0, BRT: 1, FERRY: 2 };
const KIND = { GRATUIDADE: 0, MEIA_PASSAGEM: 1 };

describe("SubsidyManager (RF09, RF15, RNF08)", function () {
  let rc, sub, trustee, gestor, validador, prefeitura, estranho;
  const opDid = "did:bora:op:1";
  const dh = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));

  beforeEach(async () => {
    [trustee, gestor, validador, prefeitura, estranho] = await ethers.getSigners();
    rc = await (await ethers.getContractFactory("RoleControl")).deploy(trustee.address);
    await rc.waitForDeployment();
    await rc.connect(trustee).assignRole(await rc.GESTOR(), gestor.address);
    await rc.connect(gestor).assignRole(await rc.OPERADOR(), validador.address);

    sub = await (await ethers.getContractFactory("SubsidyManager")).deploy(await rc.getAddress());
    await sub.waitForDeployment();
  });

  async function novoPrograma(fare = 440, kind = KIND.GRATUIDADE) {
    await sub.connect(gestor).createProgram("Gratuidade Idoso", kind, prefeitura.address, fare);
    return sub.programCount();
  }

  it("só GESTOR/TRUSTEE cria programa", async () => {
    await expect(sub.connect(estranho).createProgram("x", KIND.GRATUIDADE, prefeitura.address, 100)).to.be.reverted;
  });

  it("só OPERADOR registra validação", async () => {
    const pid = await novoPrograma();
    await expect(
      sub.connect(estranho).recordValidation(pid, opDid, MODE.BUS, dh("p1"))
    ).to.be.reverted;
  });

  it("conta validações e bloqueia dupla contagem no dia (anti-fraude)", async () => {
    const pid = await novoPrograma();
    await sub.connect(validador).recordValidation(pid, opDid, MODE.BUS, dh("p1"));
    await expect(
      sub.connect(validador).recordValidation(pid, opDid, MODE.BUS, dh("p1"))
    ).to.be.revertedWith("Subsidy: ja contabilizado hoje");
    const c = await sub.getCount(pid, opDid, MODE.BUS);
    expect(c.recorded).to.equal(1);
  });

  it("settle calcula amount = count * tarifa (RF15)", async () => {
    const pid = await novoPrograma(440);
    for (const p of ["a", "b", "c"]) {
      await sub.connect(validador).recordValidation(pid, opDid, MODE.BUS, dh(p));
    }
    await expect(sub.connect(gestor).settle(pid, opDid, MODE.BUS))
      .to.emit(sub, "Settled")
      .withArgs(pid, ethers.keccak256(ethers.toUtf8Bytes(opDid)), MODE.BUS, 3, 1320);
  });

  it("settle só liquida o que falta (idempotência por delta)", async () => {
    const pid = await novoPrograma(100);
    await sub.connect(validador).recordValidation(pid, opDid, MODE.BUS, dh("a"));
    await sub.connect(gestor).settle(pid, opDid, MODE.BUS); // liquida 1
    await sub.connect(validador).recordValidation(pid, opDid, MODE.BUS, dh("b"));
    const r = await sub.connect(gestor).settle.staticCall(pid, opDid, MODE.BUS);
    expect(r.count).to.equal(1);
    expect(r.amount).to.equal(100);
  });

  it("settle reverte se não há nada pendente", async () => {
    const pid = await novoPrograma();
    await expect(sub.connect(gestor).settle(pid, opDid, MODE.BUS)).to.be.revertedWith(
      "Subsidy: nada a liquidar"
    );
  });

  it("separa contagem por modal", async () => {
    const pid = await novoPrograma();
    await sub.connect(validador).recordValidation(pid, opDid, MODE.BUS, dh("a"));
    await sub.connect(validador).recordValidation(pid, opDid, MODE.BRT, dh("b"));
    const cBus = await sub.getCount(pid, opDid, MODE.BUS);
    const cBrt = await sub.getCount(pid, opDid, MODE.BRT);
    expect(cBus.recorded).to.equal(1);
    expect(cBrt.recorded).to.equal(1);
  });

  it("dedup diário vale por programa, independente de modal (1 subsídio/passageiro/dia)", async () => {
    const pid = await novoPrograma();
    await sub.connect(validador).recordValidation(pid, opDid, MODE.BUS, dh("a"));
    // mesmo passageiro/dia em outro modal -> barrado
    await expect(
      sub.connect(validador).recordValidation(pid, opDid, MODE.BRT, dh("a"))
    ).to.be.revertedWith("Subsidy: ja contabilizado hoje");
  });
});
