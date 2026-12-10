const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("RoleControl (RF01, RF11, RNF04)", function () {
  let roleControl, trustee, gestor, emissor, estranho;
  let TRUSTEE, GESTOR, EMISSOR, OPERADOR;

  beforeEach(async () => {
    [trustee, gestor, emissor, estranho] = await ethers.getSigners();
    roleControl = await (await ethers.getContractFactory("RoleControl")).deploy(trustee.address);
    await roleControl.waitForDeployment();
    TRUSTEE = await roleControl.TRUSTEE();
    GESTOR = await roleControl.GESTOR();
    EMISSOR = await roleControl.EMISSOR();
    OPERADOR = await roleControl.OPERADOR();
  });

  it("dá o papel TRUSTEE ao root no deploy", async () => {
    expect(await roleControl.hasRole(TRUSTEE, trustee.address)).to.equal(true);
  });

  it("TRUSTEE pode conceder GESTOR", async () => {
    await roleControl.connect(trustee).assignRole(GESTOR, gestor.address);
    expect(await roleControl.hasRole(GESTOR, gestor.address)).to.equal(true);
  });

  it("GESTOR pode conceder EMISSOR e OPERADOR (hierarquia)", async () => {
    await roleControl.connect(trustee).assignRole(GESTOR, gestor.address);
    await roleControl.connect(gestor).assignRole(EMISSOR, emissor.address);
    await roleControl.connect(gestor).assignRole(OPERADOR, emissor.address);
    expect(await roleControl.hasRole(EMISSOR, emissor.address)).to.equal(true);
    expect(await roleControl.hasRole(OPERADOR, emissor.address)).to.equal(true);
  });

  it("GESTOR NÃO pode conceder GESTOR (admin é TRUSTEE)", async () => {
    await roleControl.connect(trustee).assignRole(GESTOR, gestor.address);
    await expect(roleControl.connect(gestor).assignRole(GESTOR, estranho.address)).to.be.revertedWith(
      "RoleControl: sender nao e admin do papel"
    );
  });

  it("conta sem admin não concede papel", async () => {
    await expect(roleControl.connect(estranho).assignRole(EMISSOR, estranho.address)).to.be.reverted;
  });

  it("revoga papel corretamente", async () => {
    await roleControl.connect(trustee).assignRole(GESTOR, gestor.address);
    await roleControl.connect(trustee).revokeRole(GESTOR, gestor.address);
    expect(await roleControl.hasRole(GESTOR, gestor.address)).to.equal(false);
  });

  it("emite RoleAssigned", async () => {
    await expect(roleControl.connect(trustee).assignRole(GESTOR, gestor.address))
      .to.emit(roleControl, "RoleAssigned")
      .withArgs(GESTOR, gestor.address, trustee.address);
  });
});
