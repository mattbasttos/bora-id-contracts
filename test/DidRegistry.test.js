const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("DidRegistry (RF04, RF05, RNF02, RNF12)", function () {
  let didRegistry, passageiro, outro;
  const did = "did:bora:passageiro:abc123";
  const hash = ethers.keccak256(ethers.toUtf8Bytes("doc-v1"));

  beforeEach(async () => {
    [passageiro, outro] = await ethers.getSigners();
    didRegistry = await (await ethers.getContractFactory("DidRegistry")).deploy();
    await didRegistry.waitForDeployment();
  });

  it("qualquer wallet cria seu DID (independência)", async () => {
    await didRegistry.connect(passageiro).createDid(did, hash, "ipfs://x");
    expect(await didRegistry.isActive(did)).to.equal(true);
    expect(await didRegistry.controllerOf(did)).to.equal(passageiro.address);
  });

  it("não permite DID duplicado", async () => {
    await didRegistry.connect(passageiro).createDid(did, hash, "ipfs://x");
    await expect(didRegistry.connect(outro).createDid(did, hash, "ipfs://x")).to.be.revertedWith(
      "DidRegistry: DID ja existe"
    );
  });

  it("apenas o controller atualiza (RF05)", async () => {
    await didRegistry.connect(passageiro).createDid(did, hash, "ipfs://x");
    await expect(
      didRegistry.connect(outro).updateDid(did, ethers.ZeroHash, "ipfs://y")
    ).to.be.revertedWith("DidRegistry: apenas o controller");
  });

  it("incrementa versionId no update", async () => {
    await didRegistry.connect(passageiro).createDid(did, hash, "ipfs://x");
    await didRegistry.connect(passageiro).updateDid(did, ethers.keccak256(ethers.toUtf8Bytes("doc-v2")), "ipfs://y");
    const rec = await didRegistry.resolveDid(did);
    expect(rec.versionId).to.equal(2);
  });

  it("desativação = direito ao esquecimento (RNF12)", async () => {
    await didRegistry.connect(passageiro).createDid(did, hash, "ipfs://x");
    await didRegistry.connect(passageiro).deactivateDid(did);
    expect(await didRegistry.isActive(did)).to.equal(false);
    const rec = await didRegistry.resolveDid(did);
    expect(rec.documentHash).to.equal(ethers.ZeroHash);
    expect(rec.docUri).to.equal("");
  });
});
