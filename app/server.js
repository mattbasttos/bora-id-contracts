/*
 * Bora.ID — serviço da demonstração: emissor, validador e carteira web.
 *
 *   npm start            sobe a rede local + este servidor (http://localhost:3000)
 *   npm run carteira     só o servidor, apontando para uma rede já rodando (RPC_URL)
 *
 * Papéis neste processo (cada um com a sua chave):
 *   EMISSOR   recebe pedidos, confere elegibilidade, reserva índice on-chain e assina a credencial
 *   VALIDADOR confere apresentações (assinaturas + blockchain) e registra o subsídio do embarque
 * A carteira do passageiro roda no navegador e guarda a própria chave — o servidor nunca a vê.
 */
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const QRCode = require("qrcode");
const { ethers } = require("ethers");
const SD = require("./lib/sdjwt");
const { connect, SCENARIO, MODES, eventArg } = require("./chain");

const PORT = Number(process.env.PORT || 3000);
const RPC_URL = process.env.RPC_URL || "http://127.0.0.1:8545";

const STATUS = ["VÁLIDA", "REVOGADA", "SUSPENSA"];
const MOTIVOS = {
  FRAUDE: "Uso fraudulento",
  PERDA_CELULAR: "Perda ou roubo do celular",
  FIM_VINCULO: "Fim do vínculo (ex.: matrícula encerrada)",
  ERRO_CADASTRO: "Erro no cadastro",
};

const now = () => Math.floor(Date.now() / 1000);
const ms = (t0) => Math.round((performance.now() - t0) * 100) / 100;
const short = (s, n = 6) => (s && s.length > 2 * n + 3 ? `${s.slice(0, n + 2)}…${s.slice(-n)}` : s);

function mascararCpf(cpf) {
  const d = String(cpf).replace(/\D/g, "");
  return d.length === 11 ? `***.${d.slice(3, 6)}.***-${d.slice(9)}` : "***";
}
function primeiroNome(nome) {
  const p = String(nome).trim().split(/\s+/);
  return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0];
}
function idade(dataNasc) {
  const n = new Date(dataNasc + "T12:00:00");
  if (isNaN(n)) return null;
  const h = new Date();
  let a = h.getFullYear() - n.getFullYear();
  if (h.getMonth() < n.getMonth() || (h.getMonth() === n.getMonth() && h.getDate() < n.getDate())) a--;
  return a;
}

async function main() {
  const net = await connect({ rpcUrl: RPC_URL });
  const { provider, keys, dep, read, as, chainId, serial } = net;
  const issuerDid = SCENARIO.issuer.did;

  // ── estado off-chain (memória do processo) ───────────────────────────────
  const requests = new Map(); // pedidos de credencial (dados pessoais ficam só aqui, até a emissão)
  const issued = new Map(); // índice → metadados da credencial emitida (sem dados pessoais)
  const didDocs = new Map(); // documentos DID (simula a resolução via HTTPS/IPFS)
  const challenges = new Map(); // desafios do validador (anti-reuso de QR)
  const faucetUsed = new Set();
  const history = []; // últimas validações
  const pendingSubsidies = []; // subsídios de embarques feitos offline
  const daySalt = { day: null, salt: null }; // sal diário do hash do passageiro

  // cache do validador (o que um validador embarcado guarda para operar sem internet)
  const cache = { credDefs: new Map(), issuerActive: null, slots: new Map(), dids: new Map(), syncedAt: null };

  const app = express();
  app.use(express.json({ limit: "64kb" }));
  app.use(express.static(path.join(__dirname, "public")));
  app.get("/lib/sdjwt.js", (_q, r) => r.sendFile(path.join(__dirname, "lib", "sdjwt.js")));
  // build do ethers para o navegador (servido localmente: a carteira funciona sem CDN)
  let ethersDir = path.dirname(require.resolve("ethers"));
  while (!require("fs").existsSync(path.join(ethersDir, "dist", "ethers.umd.min.js"))) ethersDir = path.dirname(ethersDir);
  app.get("/vendor/ethers.umd.min.js", (_q, r) => r.sendFile(path.join(ethersDir, "dist", "ethers.umd.min.js")));

  const wrap = (fn) => (req, res) =>
    Promise.resolve(fn(req, res)).catch((e) => {
      const msg = e.shortMessage || e.reason || e.message;
      console.error("[erro]", req.method, req.path, msg);
      res.status(e.status || 500).json({ erro: msg });
    });
  const fail = (status, message) => Object.assign(new Error(message), { status });

  // ── proxy JSON-RPC para a carteira (só métodos seguros) ──────────────────
  const RPC_ALLOW = new Set([
    "eth_chainId", "net_version", "eth_blockNumber", "eth_call", "eth_estimateGas", "eth_gasPrice",
    "eth_maxPriorityFeePerGas", "eth_feeHistory", "eth_getBlockByNumber", "eth_getTransactionCount",
    "eth_sendRawTransaction", "eth_getTransactionReceipt", "eth_getTransactionByHash", "eth_getCode",
    "eth_getBalance",
  ]);
  app.post("/rpc", wrap(async (req, res) => {
    const calls = Array.isArray(req.body) ? req.body : [req.body];
    for (const c of calls) {
      if (!RPC_ALLOW.has(c.method)) throw fail(403, `método ${c.method} não liberado para a carteira`);
    }
    const r = await fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(req.body),
    });
    res.status(r.status).type("application/json").send(await r.text());
  }));

  // ── configuração e visão da rede ─────────────────────────────────────────
  app.get("/api/config", wrap(async (_req, res) => {
    res.json({
      chainId,
      rpcPath: "/rpc",
      didRegistry: dep.addresses.DidRegistry,
      issuer: { did: issuerDid, nome: SCENARIO.issuer.nome, endereco: keys.emissor.address },
      modais: Object.entries(MODES).map(([k, m]) => ({ id: k, nome: m.label, operadora: SCENARIO.operadoras[k].nome })),
      motivos: MOTIVOS,
    });
  }));

  async function subsidySummary() {
    const out = [];
    for (const [tipo, cfg] of Object.entries(SCENARIO.credenciais)) {
      const pid = dep.credenciais[tipo].programId;
      const p = await read.SubsidyManager.programs(pid);
      const seen = new Set();
      for (const [modal, op] of Object.entries(SCENARIO.operadoras)) {
        const key = op.did + modal;
        if (seen.has(key)) continue;
        seen.add(key);
        const [reg, liq] = await read.SubsidyManager.getCount(pid, op.did, MODES[modal].index);
        if (reg > 0n) {
          out.push({
            programa: cfg.programa,
            operadora: op.nome,
            modal: MODES[modal].label,
            registradas: Number(reg),
            liquidadas: Number(liq),
            valorCentavos: Number(reg) * Number(p.unitFare),
          });
        }
      }
    }
    return out;
  }

  app.get("/api/network", wrap(async (_req, res) => {
    const [block, genesis] = await Promise.all([provider.getBlockNumber(), provider.getBlock(0)]);
    res.json({
      chainId,
      rpcUrl: RPC_URL,
      bloco: block,
      genesis: genesis.hash,
      implantadoEm: dep.deployedAt,
      contratos: dep.addresses,
      listaRevogacao: dep.listId,
      credenciais: dep.credenciais,
      papeis: {
        TRUSTEE: keys.trustee.address,
        GESTOR: keys.gestor.address,
        EMISSOR: keys.emissor.address,
        OPERADOR: keys.operador.address,
      },
      subsidios: await subsidySummary(),
    });
  }));

  const contractByAddr = Object.fromEntries(Object.entries(read).map(([n, c]) => [dep.addresses[n].toLowerCase(), n]));
  app.get("/api/events", wrap(async (req, res) => {
    const limit = Math.min(Number(req.query.limit || 60), 200);
    const head = await provider.getBlockNumber();
    const from = Math.max(0, head - 5000);
    const all = [];
    for (const [name, c] of Object.entries(read)) {
      const logs = await c.queryFilter("*", from, head);
      for (const l of logs) {
        if (!l.fragment) continue;
        const args = {};
        l.fragment.inputs.forEach((inp, i) => {
          const v = l.args[i];
          args[inp.name] = typeof v === "bigint" ? v.toString() : v;
        });
        all.push({ bloco: l.blockNumber, idx: l.index, tx: l.transactionHash, contrato: name, evento: l.fragment.name, args });
      }
    }
    all.sort((a, b) => b.bloco - a.bloco || b.idx - a.idx);
    res.json({ bloco: head, eventos: all.slice(0, limit), contratos: contractByAddr });
  }));

  // ── carteira: faucet e documento DID ─────────────────────────────────────
  app.post("/api/faucet", wrap(async (req, res) => {
    const address = ethers.getAddress(req.body.address);
    const bal = await provider.getBalance(address);
    if (bal >= ethers.parseEther("0.01") || faucetUsed.has(address)) return res.json({ ok: true, ja: true });
    const rcpt = await serial("trustee", async () =>
      (await keys.trustee.sendTransaction({ to: address, value: ethers.parseEther("0.05") })).wait()
    );
    faucetUsed.add(address);
    res.json({ ok: true, tx: rcpt.hash });
  }));

  app.post("/api/did-docs", wrap(async (req, res) => {
    const { did, document } = req.body;
    if (!/^did:bora:0x[0-9a-fA-F]{40}$/.test(did || "")) throw fail(400, "DID inválido");
    if (!document || document.id !== did) throw fail(400, "documento DID não corresponde ao DID");
    didDocs.set(did, document);
    res.json({ ok: true, uri: `/did/${did}` });
  }));
  app.get("/did/:did", (req, res) => {
    const doc = didDocs.get(req.params.did);
    if (!doc) return res.status(404).json({ erro: "DID não encontrado neste resolvedor" });
    res.type("application/did+json").json(doc);
  });

  // ── EMISSOR: pedidos de credencial ───────────────────────────────────────
  function elegibilidade(r) {
    if (r.tipo === "idoso") {
      const a = idade(r.dados.data_nascimento);
      if (a === null) return { ok: false, regra: "Data de nascimento inválida" };
      return a >= 65
        ? { ok: true, regra: `${a} anos — gratuidade a partir de 65 anos` }
        : { ok: false, regra: `${a} anos — gratuidade só a partir de 65 anos` };
    }
    if (!r.dados.instituicao || !r.dados.matricula) return { ok: false, regra: "Falta instituição ou matrícula" };
    return { ok: true, regra: `Matrícula ${r.dados.matricula} em ${r.dados.instituicao}` };
  }

  app.post("/api/requests", wrap(async (req, res) => {
    const { did, holderAddress, tipo, dados } = req.body;
    if (!SCENARIO.credenciais[tipo]) throw fail(400, "tipo de credencial inválido");
    if (!did || !holderAddress) throw fail(400, "DID e endereço do titular são obrigatórios");
    const exigidos = tipo === "idoso" ? ["nome", "cpf", "data_nascimento"] : ["nome", "cpf", "instituicao", "matricula"];
    for (const k of exigidos) if (!dados || !String(dados[k] || "").trim()) throw fail(400, `campo obrigatório: ${k}`);
    const id = crypto.randomUUID().slice(0, 8);
    const r = { id, tipo, did, holderAddress: ethers.getAddress(holderAddress), dados, status: "pendente", criadoEm: Date.now() };
    r.elegibilidade = elegibilidade(r);
    requests.set(id, r);
    res.json({ id, status: r.status });
  }));

  function publicRequest(r) {
    return {
      id: r.id,
      tipo: r.tipo,
      did: r.did,
      status: r.status,
      criadoEm: r.criadoEm,
      elegibilidade: r.elegibilidade,
      motivo: r.motivo,
      indice: r.indice,
      // depois da emissão o emissor só mantém um resumo mascarado (minimização — LGPD)
      dados: r.dados
        ? { ...r.dados, cpf: mascararCpf(r.dados.cpf) }
        : null,
      resumo: r.resumo,
    };
  }

  app.get("/api/requests", wrap(async (_req, res) => {
    res.json([...requests.values()].sort((a, b) => b.criadoEm - a.criadoEm).map(publicRequest));
  }));

  // a carteira busca o resultado do próprio pedido (só o titular recebe a credencial)
  app.get("/api/requests/:id", wrap(async (req, res) => {
    const r = requests.get(req.params.id);
    if (!r) throw fail(404, "pedido não encontrado");
    const holder = req.query.holder && ethers.getAddress(req.query.holder);
    const out = publicRequest(r);
    if (r.credential && holder === r.holderAddress) {
      out.credencial = r.credential;
      delete r.credential; // entregue — o emissor não guarda a credencial
      r.entregue = true;
    }
    res.json(out);
  }));

  app.post("/api/requests/:id/approve", wrap(async (req, res) => {
    const r = requests.get(req.params.id);
    if (!r) throw fail(404, "pedido não encontrado");
    if (r.status !== "pendente") throw fail(409, "pedido já analisado");
    if (!r.elegibilidade.ok) throw fail(422, "não elegível: " + r.elegibilidade.regra);

    const [controller, ativo] = await Promise.all([read.DidRegistry.controllerOf(r.did), read.DidRegistry.isActive(r.did)]);
    if (!ativo || controller !== r.holderAddress) throw fail(422, "DID do passageiro não está ativo na rede");

    const cfg = SCENARIO.credenciais[r.tipo];
    const info = dep.credenciais[r.tipo];

    // 1) reserva o índice da credencial na lista de revogação (on-chain)
    const rcpt = await serial("emissor", async () =>
      (await as("emissor").RevocationRegistry.reserveIndex(dep.listId)).wait()
    );
    const indice = Number(eventArg(rcpt, read.RevocationRegistry, "IndexReserved", "index"));

    // 2) monta e assina a credencial (off-chain)
    const iat = now();
    const anos = r.tipo === "idoso" ? 5 : 1;
    const exp = iat + anos * 365 * 24 * 3600;
    const publicClaims = {
      iss: issuerDid,
      sub: r.did,
      iat,
      nbf: iat,
      exp,
      vct: `https://bora.id/credenciais/${r.tipo}`,
      schemaId: info.schemaId,
      credDefId: info.credDefId,
      status: {
        status_list: {
          idx: indice,
          uri: `bora:revocation:${chainId}:${dep.addresses.RevocationRegistry}:${dep.listId}`,
        },
      },
      cnf: { kid: `${r.did}#key-1` },
    };
    const sdClaims =
      r.tipo === "idoso"
        ? {
            nome: r.dados.nome,
            cpf: r.dados.cpf,
            data_nascimento: r.dados.data_nascimento,
            categoria: "idoso",
            beneficio: "gratuidade",
          }
        : {
            nome: r.dados.nome,
            cpf: r.dados.cpf,
            instituicao: r.dados.instituicao,
            matricula: r.dados.matricula,
            categoria: "estudante",
            beneficio: "meia-passagem",
          };
    r.credential = SD.issue(keys.emissor.signingKey, { kid: `${issuerDid}#key-1`, publicClaims, sdClaims });

    // 3) descarta os dados pessoais: fica só um resumo mascarado
    r.resumo = `${primeiroNome(r.dados.nome)} · CPF ${mascararCpf(r.dados.cpf)}`;
    r.dados = null;
    r.status = "emitida";
    r.indice = indice;
    issued.set(indice, { indice, tipo: r.tipo, did: r.did, emitidaEm: Date.now(), exp, resumo: r.resumo, programa: cfg.programa });

    res.json({ ok: true, indice, tx: rcpt.hash, bloco: rcpt.blockNumber });
  }));

  app.post("/api/requests/:id/reject", wrap(async (req, res) => {
    const r = requests.get(req.params.id);
    if (!r) throw fail(404, "pedido não encontrado");
    if (r.status !== "pendente") throw fail(409, "pedido já analisado");
    r.status = "recusada";
    r.motivo = String(req.body.motivo || "Não elegível").slice(0, 120);
    r.resumo = `${primeiroNome(r.dados.nome)} · CPF ${mascararCpf(r.dados.cpf)}`;
    r.dados = null;
    res.json({ ok: true });
  }));

  // ── EMISSOR: credenciais emitidas, revogação e suspensão ─────────────────
  app.get("/api/credentials", wrap(async (_req, res) => {
    const list = [...issued.values()].sort((a, b) => b.indice - a.indice);
    const out = await Promise.all(
      list.map(async (c) => ({ ...c, status: STATUS[Number(await read.RevocationRegistry.getStatus(dep.listId, c.indice))] }))
    );
    res.json(out);
  }));

  async function publishSnapshot(emissor) {
    // hash do bitmap atual — os validadores conferem o snapshot baixado contra este hash
    const maxIdx = Math.max(0, ...issued.keys());
    const slots = [];
    for (let s = 0; s <= Math.floor(maxIdx / 256); s++) {
      const [rv, sp] = await read.RevocationRegistry.getBitmapSlot(dep.listId, s);
      slots.push(rv.toString(16), sp.toString(16));
    }
    const hash = ethers.keccak256(ethers.toUtf8Bytes(slots.join(":")));
    return (await emissor.RevocationRegistry.updateSnapshot(dep.listId, hash, `/api/snapshot/${hash}`)).wait();
  }

  app.post("/api/credentials/:idx/:acao", wrap(async (req, res) => {
    const idx = Number(req.params.idx);
    const acao = req.params.acao;
    if (!issued.has(idx)) throw fail(404, "credencial não encontrada");
    if (!["revogar", "suspender", "reativar"].includes(acao)) throw fail(400, "ação inválida");
    const motivo = MOTIVOS[req.body.motivo] ? req.body.motivo : "ERRO_CADASTRO";
    const result = await serial("emissor", async () => {
      const e = as("emissor");
      const fn = { revogar: "revoke", suspender: "suspend", reativar: "unsuspend" }[acao];
      const r1 = await (await e.RevocationRegistry[fn](dep.listId, idx)).wait();
      // registro de auditoria: só códigos e hashes, nenhum dado pessoal
      const ref = ethers.keccak256(ethers.solidityPacked(["bytes32", "uint256"], [dep.listId, idx]));
      const cat = ethers.keccak256(ethers.toUtf8Bytes(acao.toUpperCase()));
      await (await e.AuditLog.logEvent(cat, ref, `${acao}:${motivo}:indice-${idx}`)).wait();
      const r3 = await publishSnapshot(e);
      return { tx: r1.hash, snapshotTx: r3.hash };
    });
    const status = STATUS[Number(await read.RevocationRegistry.getStatus(dep.listId, idx))];
    res.json({ ok: true, status, ...result });
  }));

  // ── VALIDADOR ────────────────────────────────────────────────────────────
  app.get("/api/verify/challenge", wrap(async (req, res) => {
    const modal = MODES[req.query.modal] ? req.query.modal : "BUS";
    const nonce = SD.b64url(ethers.randomBytes(12));
    const aud = `bora:validador:${modal.toLowerCase()}`;
    challenges.set(nonce, { aud, modal, exp: Date.now() + 120_000, used: false });
    res.json({ nonce, aud, modal, expiraEm: 120 });
  }));

  async function syncValidator() {
    for (const info of Object.values(dep.credenciais)) {
      cache.credDefs.set(info.credDefId, await read.CredentialDefinitionRegistry.getCredentialDefinition(info.credDefId));
    }
    cache.issuerActive = await read.IssuerRegistry.isActiveIssuer(issuerDid);
    const maxIdx = Math.max(0, ...issued.keys());
    for (let s = 0; s <= Math.floor(maxIdx / 256); s++) {
      const [rv, sp] = await read.RevocationRegistry.getBitmapSlot(dep.listId, s);
      cache.slots.set(s, { revoked: rv, suspended: sp });
    }
    for (const did of cache.dids.keys()) {
      cache.dids.set(did, { ativo: await read.DidRegistry.isActive(did), controller: await read.DidRegistry.controllerOf(did) });
    }
    cache.syncedAt = Date.now();
    // envia os subsídios de embarques feitos sem internet
    let enviados = 0;
    while (pendingSubsidies.length) {
      const p = pendingSubsidies.shift();
      try {
        await serial("operador", async () =>
          (await as("operador").SubsidyManager.recordValidation(p.programId, p.operatorDid, p.mode, p.dailyHash)).wait()
        );
        enviados++;
      } catch {
        /* já contabilizado no dia */
      }
    }
    return enviados;
  }

  app.post("/api/validator/sync", wrap(async (_req, res) => {
    const enviados = await syncValidator();
    res.json({ ok: true, sincronizadoEm: cache.syncedAt, subsidiosEnviados: enviados });
  }));
  app.get("/api/validator/state", wrap(async (_req, res) => {
    res.json({ sincronizadoEm: cache.syncedAt, subsidiosPendentes: pendingSubsidies.length, historico: history.slice(0, 12) });
  }));

  function dailyHash(did) {
    const day = new Date().toISOString().slice(0, 10);
    if (daySalt.day !== day) Object.assign(daySalt, { day, salt: ethers.hexlify(ethers.randomBytes(16)) });
    return ethers.keccak256(ethers.toUtf8Bytes(`${did}|${day}|${daySalt.salt}`));
  }

  app.post("/api/verify", wrap(async (req, res) => {
    const { presentation, modal: modalId = "BUS", offline = false } = req.body;
    const modal = MODES[modalId] ? modalId : "BUS";
    const steps = [];
    const tStart = performance.now();
    let ok = true;
    const step = async (id, label, fn) => {
      if (!ok) return steps.push({ id, label, ok: null, detalhe: "não executado" });
      const t0 = performance.now();
      try {
        const r = await fn();
        steps.push({ id, label, ok: true, detalhe: r.detalhe, fonte: r.fonte, ms: ms(t0) });
      } catch (e) {
        ok = false;
        steps.push({ id, label, ok: false, detalhe: e.message, fonte: e.fonte, ms: ms(t0) });
      }
    };
    const err = (m, fonte) => Object.assign(new Error(m), { fonte });

    let v = null;
    await step("formato", "Apresentação lida e assinaturas recuperadas", async () => {
      if (!presentation) throw err("nenhuma apresentação recebida", "local");
      v = SD.verifyCrypto(String(presentation).trim());
      if (!v.holder) throw err("apresentação sem a assinatura do titular", "local");
      return { detalhe: "Formato SD-JWT com vínculo ao titular", fonte: "local" };
    });

    await step("emissor", "Assinada pelo emissor registrado na blockchain", async () => {
      let cd = cache.credDefs.get(v.payload.credDefId);
      let fonte = "cache do validador";
      if (!cd) {
        if (offline) throw err("definição da credencial não está no cache — sincronize o validador", "cache do validador");
        cd = await read.CredentialDefinitionRegistry.getCredentialDefinition(v.payload.credDefId);
        cache.credDefs.set(v.payload.credDefId, cd);
        fonte = "blockchain";
      }
      const registered = ethers.getAddress(ethers.hexlify(cd.publicKey));
      if (registered !== v.issuerAddress) throw err("assinatura não corresponde à chave do emissor", fonte);
      if (cd.issuerDid !== v.payload.iss) throw err("emissor diferente do registrado", fonte);
      return { detalhe: `${short(registered)} = chave da definição ${short(v.payload.credDefId)}`, fonte };
    });

    await step("emissor_ativo", "Emissor ativo no registro de emissores", async () => {
      let ativo = cache.issuerActive;
      let fonte = "cache do validador";
      if (ativo === null || !offline) {
        if (offline) throw err("sem cache do registro de emissores", fonte);
        ativo = await read.IssuerRegistry.isActiveIssuer(v.payload.iss);
        cache.issuerActive = ativo;
        fonte = "blockchain";
      }
      if (!ativo) throw err("emissor suspenso ou revogado", fonte);
      return { detalhe: v.payload.iss, fonte };
    });

    await step("divulgacao", "Dados revelados conferem com a credencial", async () => {
      const n = Object.keys(v.revealed).length;
      return { detalhe: `${n} de ${v.totalSdClaims} campos revelados; os outros continuam ocultos`, fonte: "local" };
    });

    await step("titular", "Apresentada pelo dono da carteira", async () => {
      const did = v.payload.sub;
      const fromDid = ethers.getAddress(did.replace("did:bora:", ""));
      if (fromDid !== v.holder.address) throw err("assinatura do titular não corresponde ao DID", "local");
      let st = cache.dids.get(did);
      let fonte = "cache do validador";
      if (!offline || !st) {
        if (offline) {
          // sem cache do DID: aceita a prova criptográfica, sem checar desativação
          return { detalhe: "assinatura confere com o DID (situação do DID será checada ao sincronizar)", fonte: "local" };
        }
        st = { ativo: await read.DidRegistry.isActive(did), controller: await read.DidRegistry.controllerOf(did) };
        cache.dids.set(did, st);
        fonte = "blockchain";
      }
      if (!st.ativo) throw err("DID desativado pelo titular", fonte);
      if (st.controller !== v.holder.address) throw err("titular não é o controlador do DID", fonte);
      return { detalhe: `${short(did, 8)} ativo`, fonte };
    });

    await step("desafio", "Resposta ao desafio deste validador (anti-reuso)", async () => {
      const ch = challenges.get(v.holder.nonce);
      if (!ch) throw err("desafio desconhecido — apresentação de outro validador ou forjada", "local");
      if (ch.used) throw err("este QR já foi usado — possível print ou cópia", "local");
      if (Date.now() > ch.exp) throw err("desafio expirado — gere um novo QR", "local");
      if (ch.aud !== v.holder.aud) throw err("apresentação destinada a outro validador", "local");
      ch.used = true;
      return { detalhe: `nonce ${v.holder.nonce} usado uma única vez`, fonte: "local" };
    });

    await step("validade", "Dentro do prazo de validade", async () => {
      const t = now();
      if (v.payload.nbf && t < v.payload.nbf) throw err("credencial ainda não vale", "local");
      if (t > v.payload.exp) throw err("credencial vencida", "local");
      return { detalhe: `vale até ${new Date(v.payload.exp * 1000).toLocaleDateString("pt-BR")}`, fonte: "local" };
    });

    let statusIdx = null;
    await step("revogacao", "Situação na lista de revogação", async () => {
      const idx = v.payload.status.status_list.idx;
      const slot = Math.floor(idx / 256);
      const bit = 1n << BigInt(idx % 256);
      let s = cache.slots.get(slot);
      let fonte = "snapshot local";
      if (!offline) {
        const [rv, sp] = await read.RevocationRegistry.getBitmapSlot(dep.listId, slot);
        s = { revoked: rv, suspended: sp };
        cache.slots.set(slot, s);
        fonte = "blockchain";
      } else if (!s) {
        throw err("sem snapshot da lista — sincronize o validador", fonte);
      }
      statusIdx = s.revoked & bit ? 1 : s.suspended & bit ? 2 : 0;
      if (statusIdx === 1) throw err(`índice ${idx}: REVOGADA`, fonte);
      if (statusIdx === 2) throw err(`índice ${idx}: SUSPENSA`, fonte);
      return { detalhe: `índice ${idx}: VÁLIDA (consulta O(1) no bitmap)`, fonte };
    });

    let tipo = null;
    await step("beneficio", "Benefício reconhecido", async () => {
      const { categoria, beneficio } = v.revealed;
      if (!categoria || !beneficio) throw err("a carteira precisa revelar categoria e benefício", "local");
      tipo = categoria === "idoso" ? "idoso" : categoria === "estudante" ? "estudante" : null;
      if (!tipo) throw err(`categoria desconhecida: ${categoria}`, "local");
      return { detalhe: `${categoria} — ${beneficio}`, fonte: "local" };
    });

    const decisaoMs = ms(tStart);
    const resultado = {
      aprovado: ok,
      decisaoMs,
      modal: MODES[modal].label,
      operadora: SCENARIO.operadoras[modal].nome,
      offline,
      steps,
      revelado: v ? v.revealed : {},
      ocultos: v ? v.totalSdClaims - Object.keys(v.revealed).length : 0,
      subsidio: null,
    };

    // subsídio: registrado depois da decisão (não atrasa o embarque)
    if (ok) {
      const info = dep.credenciais[tipo];
      const cfg = SCENARIO.credenciais[tipo];
      const entry = {
        programId: info.programId,
        operatorDid: SCENARIO.operadoras[modal].did,
        mode: MODES[modal].index,
        dailyHash: dailyHash(v.payload.sub),
      };
      const valor = cfg.kind === 0 ? SCENARIO.tarifaCentavos : SCENARIO.tarifaCentavos / 2;
      if (offline) {
        pendingSubsidies.push(entry);
        resultado.subsidio = { status: "na fila", programa: cfg.programa, valorCentavos: valor, detalhe: "será registrado na próxima sincronização" };
      } else {
        try {
          const rc = await serial("operador", async () =>
            (await as("operador").SubsidyManager.recordValidation(entry.programId, entry.operatorDid, entry.mode, entry.dailyHash)).wait()
          );
          resultado.subsidio = { status: "registrado", programa: cfg.programa, valorCentavos: valor, tx: rc.hash, bloco: rc.blockNumber };
        } catch (e) {
          const m = e.shortMessage || e.reason || e.message;
          resultado.subsidio = /contabilizado/.test(m)
            ? { status: "já registrado hoje", programa: cfg.programa, valorCentavos: 0, detalhe: "um subsídio por passageiro por dia — sem duplicidade" }
            : { status: "falhou", programa: cfg.programa, detalhe: m };
        }
      }
    }

    history.unshift({
      em: Date.now(),
      aprovado: ok,
      decisaoMs,
      modal: MODES[modal].label,
      motivo: ok ? null : (steps.find((s) => s.ok === false) || {}).detalhe,
      offline,
    });
    history.length = Math.min(history.length, 30);
    res.json(resultado);
  }));

  // ── QR code (SVG) ────────────────────────────────────────────────────────
  app.post("/api/qr", wrap(async (req, res) => {
    const svg = await QRCode.toString(String(req.body.data || ""), { type: "svg", errorCorrectionLevel: "L", margin: 1 });
    res.type("image/svg+xml").send(svg);
  }));

  await syncValidator();
  app.listen(PORT, () => {
    console.log("");
    console.log("  Bora.ID pronto.");
    console.log(`  Carteira e painéis:  http://localhost:${PORT}`);
    console.log(`  Rede (RPC):          ${RPC_URL}  · chainId ${chainId}`);
    console.log("");
  });
}

main().catch((e) => {
  console.error("Falha ao iniciar:", e.message);
  process.exit(1);
});
