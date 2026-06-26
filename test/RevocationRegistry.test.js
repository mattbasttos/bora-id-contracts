const { expect } = require("chai");
const { ethers } = require("hardhat");

const STATUS = { VALID: 0, REVOKED: 1, SUSPENDED: 2 };

describe("RevocationRegistry — StatusList2021 (RF03, RF06-08, RNF05/06/09)", function () {
  let rc, rev, trustee, gestor, emissor, estranho;
  let listId;

  beforeEach(async () => {
    [trustee, gestor, emissor, estranho] = await ethers.getSigners();
    rc = await (await ethers.getContractFactory("RoleControl")).deploy(trustee.address);
    await rc.waitForDeployment();
    await rc.connect(trustee).assignRole(await rc.GESTOR(), gestor.address);
    await rc.connect(gestor).assignRole(await rc.EMISSOR(), emissor.address);

    rev = await (await ethers.getContractFactory("RevocationRegistry")).deploy(await rc.getAddress());
    await rev.waitForDeployment();

    const tx = await rev.connect(emissor).createStatusList("did:bora:op:1", 1000);
    const rcpt = await tx.wait();
    listId = rcpt.logs
      .map((l) => {
        try {
          return rev.interface.parseLog(l);
        } catch {
          return null;
        }
      })
      .find((p) => p && p.name === "StatusListCreated").args.listId;
  });

  it("só EMISSOR cria StatusList", async () => {
    await expect(rev.connect(estranho).createStatusList("x", 10)).to.be.reverted;
  });

  it("reserva índices sequenciais", async () => {
    expect(await rev.connect(emissor).reserveIndex.staticCall(listId)).to.equal(0);
    await rev.connect(emissor).reserveIndex(listId);
    expect(await rev.connect(emissor).reserveIndex.staticCall(listId)).to.equal(1);
  });

  it("status inicial é VALID", async () => {
    expect(await rev.getStatus(listId, 42)).to.equal(STATUS.VALID);
  });

  it("revoga e lê REVOKED (bitmap O(1))", async () => {
    await rev.connect(emissor).revoke(listId, 42);
    expect(await rev.getStatus(listId, 42)).to.equal(STATUS.REVOKED);
  });

  it("suspende / remove suspensão", async () => {
    await rev.connect(emissor).suspend(listId, 7);
    expect(await rev.getStatus(listId, 7)).to.equal(STATUS.SUSPENDED);
    await rev.connect(emissor).unsuspend(listId, 7);
    expect(await rev.getStatus(listId, 7)).to.equal(STATUS.VALID);
  });

  it("revogação é definitiva (não dá unsuspend)", async () => {
    await rev.connect(emissor).revoke(listId, 9);
    await expect(rev.connect(emissor).unsuspend(listId, 9)).to.be.revertedWith(
      "Revocation: revogada e definitiva"
    );
  });

  it("batchRevoke revoga vários (RNF08)", async () => {
    await rev.connect(emissor).batchRevoke(listId, [1, 2, 300]);
    expect(await rev.getStatus(listId, 1)).to.equal(STATUS.REVOKED);
    expect(await rev.getStatus(listId, 2)).to.equal(STATUS.REVOKED);
    expect(await rev.getStatus(listId, 300)).to.equal(STATUS.REVOKED);
    expect(await rev.getStatus(listId, 3)).to.equal(STATUS.VALID);
  });

  it("índices em slots diferentes (>256) funcionam", async () => {
    await rev.connect(emissor).revoke(listId, 0);
    await rev.connect(emissor).revoke(listId, 257); // slot 1, bit 1
    expect(await rev.getStatus(listId, 0)).to.equal(STATUS.REVOKED);
    expect(await rev.getStatus(listId, 257)).to.equal(STATUS.REVOKED);
    expect(await rev.getStatus(listId, 1)).to.equal(STATUS.VALID);
    expect(await rev.getStatus(listId, 256)).to.equal(STATUS.VALID);
  });

  it("ancora snapshot assinado (RF07/RNF09)", async () => {
    const h = ethers.keccak256(ethers.toUtf8Bytes("snap"));
    await rev.connect(emissor).updateSnapshot(listId, h, "ipfs://snap");
    const s = await rev.getSnapshot(listId);
    expect(s.snapshotHash).to.equal(h);
    expect(s.uri).to.equal("ipfs://snap");
  });

  it("revert ao revogar fora dos limites de capacidade", async () => {
    await expect(rev.connect(emissor).revoke(listId, 1000)).to.be.revertedWith(
      "Revocation: index fora do limite"
    );
  });
});
