// scripts/deploy.js
// Faz o deploy de toda a stack Bora.ID e imprime os endereços.
// Uso:
//   npx hardhat run scripts/deploy.js                 (rede hardhat efêmera)
//   npx hardhat run scripts/deploy.js --network besu  (Hyperledger Besu)

const { ethers, network } = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  const signers = await ethers.getSigners();
  const deployer = signers[0];
  console.log("=".repeat(70));
  console.log("Deploy Bora.ID — rede:", network.name);
  console.log("Deployer / root TRUSTEE:", deployer.address);
  console.log("=".repeat(70));

  // 1) RoleControl — o deployer vira o TRUSTEE raiz
  const RoleControl = await ethers.getContractFactory("RoleControl");
  const roleControl = await RoleControl.deploy(deployer.address);
  await roleControl.waitForDeployment();
  const roleControlAddr = await roleControl.getAddress();

  // 2) DidRegistry — independente
  const DidRegistry = await ethers.getContractFactory("DidRegistry");
  const didRegistry = await DidRegistry.deploy();
  await didRegistry.waitForDeployment();

  // 3) IssuerRegistry
  const IssuerRegistry = await ethers.getContractFactory("IssuerRegistry");
  const issuerRegistry = await IssuerRegistry.deploy(roleControlAddr);
  await issuerRegistry.waitForDeployment();

  // 4) SchemaRegistry
  const SchemaRegistry = await ethers.getContractFactory("SchemaRegistry");
  const schemaRegistry = await SchemaRegistry.deploy(roleControlAddr);
  await schemaRegistry.waitForDeployment();

  // 5) RevocationRegistry
  const RevocationRegistry = await ethers.getContractFactory("RevocationRegistry");
  const revocationRegistry = await RevocationRegistry.deploy(roleControlAddr);
  await revocationRegistry.waitForDeployment();

  // 6) CredentialDefinitionRegistry (depende de schema + revocation)
  const CredDefRegistry = await ethers.getContractFactory("CredentialDefinitionRegistry");
  const credDefRegistry = await CredDefRegistry.deploy(
    roleControlAddr,
    await schemaRegistry.getAddress(),
    await revocationRegistry.getAddress()
  );
  await credDefRegistry.waitForDeployment();

  // 7) SubsidyManager
  const SubsidyManager = await ethers.getContractFactory("SubsidyManager");
  const subsidyManager = await SubsidyManager.deploy(roleControlAddr);
  await subsidyManager.waitForDeployment();

  // 8) AuditLog
  const AuditLog = await ethers.getContractFactory("AuditLog");
  const auditLog = await AuditLog.deploy(roleControlAddr);
  await auditLog.waitForDeployment();

  // 9) LegacyMappingRegistry
  const LegacyMappingRegistry = await ethers.getContractFactory("LegacyMappingRegistry");
  const legacyRegistry = await LegacyMappingRegistry.deploy(roleControlAddr);
  await legacyRegistry.waitForDeployment();

  const addresses = {
    network: network.name,
    deployer: deployer.address,
    RoleControl: roleControlAddr,
    DidRegistry: await didRegistry.getAddress(),
    IssuerRegistry: await issuerRegistry.getAddress(),
    SchemaRegistry: await schemaRegistry.getAddress(),
    RevocationRegistry: await revocationRegistry.getAddress(),
    CredentialDefinitionRegistry: await credDefRegistry.getAddress(),
    SubsidyManager: await subsidyManager.getAddress(),
    AuditLog: await auditLog.getAddress(),
    LegacyMappingRegistry: await legacyRegistry.getAddress(),
  };

  console.log("\nContratos publicados:");
  for (const [k, v] of Object.entries(addresses)) {
    if (k !== "network" && k !== "deployer") console.log(`  ${k.padEnd(30)} ${v}`);
  }

  // Persiste para uso por front-end / scripts
  const outDir = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `${network.name}.json`);
  fs.writeFileSync(outFile, JSON.stringify(addresses, null, 2));
  console.log(`\nEndereços salvos em: ${outFile}`);

  return addresses;
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
