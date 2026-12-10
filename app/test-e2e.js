/*
 * Teste ponta a ponta da demonstração (com o serviço rodando: npm start).
 *   npm run test:app
 *
 * Faz o papel da carteira via código e percorre a jornada completa:
 * criar DID → pedir credencial → emissor aprova → apresentar → validar →
 * reuso de QR barrado → revogar → embarque negado → modo offline.
 */
const { ethers } = require("ethers");
const SD = require("./lib/sdjwt");

const BASE = process.env.BASE_URL || "http://localhost:3000";
let passed = 0;
let failed = 0;

async function api(method, path, body) {
  const r = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${j.erro || ""}`);
  return j;
}
function check(name, cond, extra = "") {
  if (cond) {
    passed++;
    console.log(`  ✔ ${name}${extra ? "  — " + extra : ""}`);
  } else {
    failed++;
    console.log(`  ✘ ${name}${extra ? "  — " + extra : ""}`);
  }
}

async function newWallet(cfg) {
  const provider = new ethers.JsonRpcProvider(BASE + "/rpc", cfg.chainId, { staticNetwork: true, cacheTimeout: -1 });
  const w = ethers.Wallet.createRandom().connect(provider);
  const did = `did:bora:${w.address}`;
  await api("POST", "/api/faucet", { address: w.address });
  const doc = { "@context": ["https://www.w3.org/ns/did/v1"], id: did, controller: did };
  await api("POST", "/api/did-docs", { did, document: doc });
  const reg = new ethers.Contract(cfg.didRegistry, ["function createDid(string,bytes32,string)", "function isActive(string) view returns (bool)"], w);
  await (await reg.createDid(did, ethers.keccak256(ethers.toUtf8Bytes(JSON.stringify(doc))), `${BASE}/did/${did}`)).wait();
  return { w, did, reg };
}

async function requestAndApprove(wallet, tipo, dados) {
  const { id } = await api("POST", "/api/requests", { did: wallet.did, holderAddress: wallet.w.address, tipo, dados });
  const appr = await api("POST", `/api/requests/${id}/approve`, {});
  const r = await api("GET", `/api/requests/${id}?holder=${wallet.w.address}`);
  return { id, appr, credencial: r.credencial };
}

async function present(wallet, credencial, modal = "BUS", reveal = ["categoria", "beneficio"]) {
  const ch = await api("GET", `/api/verify/challenge?modal=${modal}`);
  return SD.present(credencial, wallet.w.signingKey, { reveal, nonce: ch.nonce, aud: ch.aud });
}

async function main() {
  console.log(`\nTeste ponta a ponta — ${BASE}\n`);
  const cfg = await api("GET", "/api/config");
  check("serviço no ar e conectado à rede", !!cfg.didRegistry, `chainId ${cfg.chainId}`);

  // 1) carteira + DID on-chain
  const raimunda = await newWallet(cfg);
  check("DID do passageiro registrado on-chain", await raimunda.reg.isActive(raimunda.did), raimunda.did);

  // 2) pedido não elegível é barrado
  const jovem = await api("POST", "/api/requests", {
    did: raimunda.did, holderAddress: raimunda.w.address, tipo: "idoso",
    dados: { nome: "Teste Jovem", cpf: "11111111111", data_nascimento: "1990-01-01" },
  });
  let barrado = false;
  try { await api("POST", `/api/requests/${jovem.id}/approve`, {}); } catch { barrado = true; }
  check("pedido de gratuidade de pessoa com menos de 65 anos é barrado", barrado);

  // 3) emissão
  const em = await requestAndApprove(raimunda, "idoso", {
    nome: "Raimunda Ferreira da Silva", cpf: "123.456.789-09", data_nascimento: "1957-03-14",
  });
  check("emissor reservou índice on-chain e assinou a credencial", !!em.credencial, `índice ${em.appr.indice}, tx ${em.appr.tx.slice(0, 12)}…`);
  const insp = SD.inspect(em.credencial);
  check("credencial pertence ao DID do passageiro", insp.payload.sub === raimunda.did);
  check("dados pessoais ficam em divulgações separadas (5 campos)", insp.disclosures.length === 5);

  const again = await api("GET", `/api/requests/${em.id}?holder=${raimunda.w.address}`);
  check("emissor não guarda a credencial depois de entregar", !again.credencial && !again.dados, again.resumo);

  // 4) apresentação com divulgação seletiva + validação
  const vp = await present(raimunda, em.credencial, "BUS");
  const ok1 = await api("POST", "/api/verify", { presentation: vp, modal: "BUS" });
  check("embarque liberado", ok1.aprovado, `decisão em ${ok1.decisaoMs} ms`);
  check("decisão abaixo de 200 ms (RNF05)", ok1.decisaoMs < 200);
  check("validador só viu categoria e benefício", Object.keys(ok1.revelado).sort().join(",") === "beneficio,categoria", `${ok1.ocultos} campos ocultos`);
  check("subsídio registrado on-chain", ok1.subsidio && ok1.subsidio.status === "registrado", ok1.subsidio && ok1.subsidio.programa);

  // 5) reuso do mesmo QR
  const reuse = await api("POST", "/api/verify", { presentation: vp, modal: "BUS" });
  check("reuso do mesmo QR é barrado", !reuse.aprovado && /já foi usado/.test(reuse.steps.find((s) => s.ok === false).detalhe));

  // 6) segunda viagem no dia: embarque liberado, sem segundo subsídio
  const vp2 = await present(raimunda, em.credencial, "FERRY");
  const ok2 = await api("POST", "/api/verify", { presentation: vp2, modal: "FERRY" });
  check("segunda viagem no dia liberada sem subsídio duplicado", ok2.aprovado && ok2.subsidio.status === "já registrado hoje");

  // 7) credencial adulterada
  const fake = vp.replace(/~[^~]+~/, "~" + SD.b64url(ethers.toUtf8Bytes(JSON.stringify(["x", "categoria", "idoso"]))) + "~");
  const bad = await api("POST", "/api/verify", { presentation: fake, modal: "BUS" });
  check("dado inventado na apresentação é rejeitado", !bad.aprovado);

  // 8) carteira de outra pessoa apresentando a credencial
  const outro = ethers.Wallet.createRandom();
  const ch = await api("GET", "/api/verify/challenge?modal=BUS");
  const roubada = SD.present(em.credencial, outro.signingKey, { reveal: ["categoria", "beneficio"], nonce: ch.nonce, aud: ch.aud });
  const r3 = await api("POST", "/api/verify", { presentation: roubada, modal: "BUS" });
  check("credencial copiada para outro celular é rejeitada", !r3.aprovado);

  // 9) revogação
  await api("POST", `/api/credentials/${em.appr.indice}/revogar`, { motivo: "PERDA_CELULAR" });
  const vp3 = await present(raimunda, em.credencial, "BUS");
  const r4 = await api("POST", "/api/verify", { presentation: vp3, modal: "BUS" });
  check("após revogação o embarque é negado", !r4.aprovado && /REVOGADA/.test(r4.steps.find((s) => s.ok === false).detalhe));

  // 10) estudante (meia-passagem) e modo offline
  const joao = await newWallet(cfg);
  const est = await requestAndApprove(joao, "estudante", {
    nome: "João Pedro Monteiro", cpf: "987.654.321-00", instituicao: "UFPA", matricula: "202312345",
  });
  await api("POST", "/api/validator/sync", {});
  const vpOff = await present(joao, est.credencial, "BRT");
  const off = await api("POST", "/api/verify", { presentation: vpOff, modal: "BRT", offline: true });
  check("validação sem internet funciona com o cache sincronizado", off.aprovado, `${off.decisaoMs} ms, subsídio ${off.subsidio.status}`);
  const sync = await api("POST", "/api/validator/sync", {});
  check("subsídio do embarque offline enviado ao sincronizar", sync.subsidiosEnviados === 1);

  // 11) nenhum dado pessoal nos eventos da blockchain
  const ev = await api("GET", "/api/events?limit=200");
  const dump = JSON.stringify(ev.eventos);
  const pii = ["Raimunda", "123.456.789", "12345678909", "1957-03-14", "João", "987.654.321", "202312345"];
  check("nenhum dado pessoal nos eventos on-chain (LGPD)", !pii.some((p) => dump.includes(p)), `${ev.eventos.length} eventos conferidos`);

  console.log(`\n  ${passed} verificações passaram, ${failed} falharam.\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("\n  Erro:", e.message, "\n  O serviço está rodando? (npm start)\n");
  process.exit(1);
});
