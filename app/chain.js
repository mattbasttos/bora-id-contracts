/*
 * Bora.ID — conexão com a rede, implantação dos contratos e cenário inicial.
 *
 * Ao iniciar, verifica se os contratos já estão na rede (deployments/app-<chainId>.json).
 * Se não estiverem (primeira execução ou rede reiniciada), implanta os 10 contratos
 * e configura governança, emissor, esquemas, lista de revogação e programas.
 */
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const ROOT = path.join(__dirname, "..");
const ARTIFACTS = path.join(ROOT, "artifacts", "contracts");

// Mnemônico padrão das contas de teste do Hardhat (público — só para rede local).
const HARDHAT_MNEMONIC = "test test test test test test test test test test test junk";

// ── cenário (Belém) ─────────────────────────────────────────────────────────
const SCENARIO = {
  issuer: {
    did: "did:bora:emissor:mobilidade-belem",
    nome: "Autoridade de Mobilidade de Belém (emissor de demonstração)",
    cnpj: "00.000.000/0001-91",
  },
  operadoras: {
    BUS: { did: "did:bora:operadora:consorcio-belem", nome: "Consórcio de ônibus de Belém" },
    BRT: { did: "did:bora:operadora:consorcio-belem", nome: "Consórcio de ônibus de Belém" },
    FERRY: { did: "did:bora:operadora:hidroviario-belem", nome: "Hidroviário de Belém" },
  },
  tarifaCentavos: 440,
  credenciais: {
    idoso: {
      schema: "CredencialIdoso",
      atributos: ["nome", "cpf", "data_nascimento", "categoria", "beneficio"],
      programa: "Gratuidade Idoso 2026",
      kind: 0, // GRATUIDADE
    },
    estudante: {
      schema: "CredencialEstudante",
      atributos: ["nome", "cpf", "instituicao", "matricula", "categoria", "beneficio"],
      programa: "Meia-Passagem Estudantil 2026",
      kind: 1, // MEIA_PASSAGEM
    },
  },
};

// Modais: índice no enum do SubsidyManager e bit no IssuerRegistry
const MODES = {
  BUS: { index: 0, bit: 1n, label: "Ônibus" },
  BRT: { index: 1, bit: 2n, label: "BRT" },
  FERRY: { index: 2, bit: 4n, label: "Barca" },
};

const CONTRACTS = {
  RoleControl: "auth/RoleControl.sol/RoleControl.json",
  DidRegistry: "did/DidRegistry.sol/DidRegistry.json",
  IssuerRegistry: "issuers/IssuerRegistry.sol/IssuerRegistry.json",
  SchemaRegistry: "credentials/SchemaRegistry.sol/SchemaRegistry.json",
  RevocationRegistry: "credentials/RevocationRegistry.sol/RevocationRegistry.json",
  CredentialDefinitionRegistry: "credentials/CredentialDefinitionRegistry.sol/CredentialDefinitionRegistry.json",
  SubsidyManager: "subsidies/SubsidyManager.sol/SubsidyManager.json",
  AuditLog: "audit/AuditLog.sol/AuditLog.json",
  LegacyMappingRegistry: "legacy/LegacyMappingRegistry.sol/LegacyMappingRegistry.json",
};

function artifact(name) {
  const file = path.join(ARTIFACTS, CONTRACTS[name]);
  if (!fs.existsSync(file)) {
    throw new Error(`Artefato ${name} não encontrado. Rode "npm run compile" antes.`);
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// Fila por conta: evita conflito de nonce quando duas requisições usam a mesma chave
const queues = new Map();
function serial(key, fn) {
  const prev = queues.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  queues.set(key, next.catch(() => {}));
  return next;
}

function loadKeys(provider) {
  const env = process.env;
  const fromEnv = (k) => (env[k] ? new ethers.Wallet(env[k], provider) : null);
  const mnemonic = ethers.Mnemonic.fromPhrase(env.MNEMONIC || HARDHAT_MNEMONIC);
  const derive = (i) => ethers.HDNodeWallet.fromMnemonic(mnemonic, `m/44'/60'/0'/0/${i}`).connect(provider);
  return {
    trustee: fromEnv("TRUSTEE_KEY") || derive(0),
    gestor: fromEnv("GESTOR_KEY") || derive(1),
    emissor: fromEnv("EMISSOR_KEY") || derive(2),
    operador: fromEnv("OPERADOR_KEY") || derive(3),
    prefeitura: fromEnv("PREFEITURA_KEY") || derive(4),
  };
}

async function waitForRpc(provider, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      return await provider.getNetwork();
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error("Não foi possível conectar à rede em " + provider._getConnection().url);
}

function eventArg(receipt, contract, eventName, argName) {
  for (const log of receipt.logs) {
    try {
      const parsed = contract.interface.parseLog(log);
      if (parsed && parsed.name === eventName) return parsed.args[argName];
    } catch {
      /* log de outro contrato */
    }
  }
  throw new Error(`Evento ${eventName} não encontrado`);
}

async function deployAndBootstrap(provider, keys, chainId, log) {
  const { trustee, gestor, emissor, operador, prefeitura } = keys;

  // Garante saldo nas contas de papel (necessário em redes com gas pago)
  for (const w of [gestor, emissor, operador, prefeitura]) {
    const bal = await provider.getBalance(w.address);
    if (bal < ethers.parseEther("1")) {
      await (await trustee.sendTransaction({ to: w.address, value: ethers.parseEther("10") })).wait();
    }
  }

  log("Implantando contratos…");
  const deployed = {};
  const deploy = async (name, ...args) => {
    const a = artifact(name);
    const f = new ethers.ContractFactory(a.abi, a.bytecode, trustee);
    const c = await f.deploy(...args);
    await c.waitForDeployment();
    deployed[name] = await c.getAddress();
    log(`  ${name.padEnd(30)} ${deployed[name]}`);
    return c;
  };

  const rc = await deploy("RoleControl", trustee.address);
  const rcAddr = deployed.RoleControl;
  await deploy("DidRegistry");
  await deploy("IssuerRegistry", rcAddr);
  await deploy("SchemaRegistry", rcAddr);
  await deploy("RevocationRegistry", rcAddr);
  await deploy("CredentialDefinitionRegistry", rcAddr, deployed.SchemaRegistry, deployed.RevocationRegistry);
  await deploy("SubsidyManager", rcAddr);
  await deploy("AuditLog", rcAddr);
  await deploy("LegacyMappingRegistry", rcAddr);

  const c = contractsAt(deployed, provider);
  const tx = async (p) => (await p).wait();

  log("Configurando governança e emissor…");
  await tx(rc.assignRole(await rc.GESTOR(), gestor.address));
  const modes = MODES.BUS.bit | MODES.BRT.bit | MODES.FERRY.bit;
  await tx(
    c.IssuerRegistry.connect(gestor).registerIssuer(
      SCENARIO.issuer.did,
      SCENARIO.issuer.cnpj,
      modes,
      ethers.keccak256(ethers.toUtf8Bytes(SCENARIO.issuer.nome)),
      emissor.address
    )
  );
  await tx(c.RoleControl.connect(gestor).assignRole(await rc.EMISSOR(), emissor.address));
  await tx(c.RoleControl.connect(gestor).assignRole(await rc.OPERADOR(), operador.address));

  log("Criando lista de revogação, esquemas e definições de credencial…");
  const listRcpt = await tx(c.RevocationRegistry.connect(emissor).createStatusList(SCENARIO.issuer.did, 1_000_000));
  const listId = eventArg(listRcpt, c.RevocationRegistry, "StatusListCreated", "listId");

  const credenciais = {};
  for (const [tipo, cfg] of Object.entries(SCENARIO.credenciais)) {
    await tx(c.SchemaRegistry.connect(emissor).createSchema(SCENARIO.issuer.did, cfg.schema, "1.0", cfg.atributos));
    const schemaId = await c.SchemaRegistry.computeSchemaId(SCENARIO.issuer.did, cfg.schema, "1.0");
    const cdRcpt = await tx(
      c.CredentialDefinitionRegistry.connect(emissor).createCredentialDefinition(
        SCENARIO.issuer.did,
        schemaId,
        listId,
        ethers.getBytes(emissor.address), // chave pública de assinatura (endereço secp256k1)
        `${tipo}-2026`
      )
    );
    const credDefId = eventArg(cdRcpt, c.CredentialDefinitionRegistry, "CredentialDefinitionCreated", "credDefId");
    const pRcpt = await tx(
      c.SubsidyManager.connect(gestor).createProgram(
        cfg.programa,
        cfg.kind,
        prefeitura.address,
        cfg.kind === 0 ? SCENARIO.tarifaCentavos : SCENARIO.tarifaCentavos / 2
      )
    );
    const programId = eventArg(pRcpt, c.SubsidyManager, "ProgramCreated", "programId");
    credenciais[tipo] = { schemaId, credDefId, programId: Number(programId) };
  }

  const genesis = await provider.getBlock(0);
  return {
    chainId: Number(chainId),
    genesisHash: genesis.hash,
    deployedAt: new Date().toISOString(),
    addresses: deployed,
    listId,
    credenciais,
  };
}

function contractsAt(addresses, runner) {
  const out = {};
  for (const name of Object.keys(CONTRACTS)) {
    if (addresses[name]) out[name] = new ethers.Contract(addresses[name], artifact(name).abi, runner);
  }
  return out;
}

async function connect({ rpcUrl, log = console.log }) {
  const provider = new ethers.JsonRpcProvider(rpcUrl, undefined, { cacheTimeout: -1 });
  provider.pollingInterval = 500;
  const net = await waitForRpc(provider);
  const chainId = Number(net.chainId);
  const keys = loadKeys(provider);

  const depDir = path.join(ROOT, "deployments");
  const depFile = path.join(depDir, `app-${chainId}.json`);
  let dep = null;
  if (fs.existsSync(depFile)) {
    dep = JSON.parse(fs.readFileSync(depFile, "utf8"));
    const genesis = await provider.getBlock(0);
    const code = await provider.getCode(dep.addresses.RoleControl);
    if (dep.genesisHash !== genesis.hash || code === "0x") {
      log("Rede reiniciada desde a última execução — reimplantando contratos.");
      dep = null;
    }
  }
  if (!dep) {
    dep = await deployAndBootstrap(provider, keys, chainId, log);
    fs.mkdirSync(depDir, { recursive: true });
    fs.writeFileSync(depFile, JSON.stringify(dep, null, 2));
    log(`Implantação salva em deployments/app-${chainId}.json`);
  } else {
    log(`Contratos já implantados (deployments/app-${chainId}.json).`);
  }

  const read = contractsAt(dep.addresses, provider);
  const as = (role) => contractsAt(dep.addresses, keys[role]);
  return { provider, keys, dep, read, as, chainId, serial };
}

module.exports = { connect, SCENARIO, MODES, CONTRACTS, artifact, serial, eventArg };
