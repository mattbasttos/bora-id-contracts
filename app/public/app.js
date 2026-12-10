/* Bora.ID — carteira do passageiro + painéis do emissor, validador e rede.
   A chave da carteira é gerada e guardada só neste navegador. */
(() => {
  "use strict";
  const { ethers, BoraSDJWT: SD } = window;

  // ── utilitários ──────────────────────────────────────────────────────────
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const short = (s, n = 6) => (s && s.length > 2 * n + 3 ? `${s.slice(0, n + 2)}…${s.slice(-n)}` : s || "");
  const brl = (c) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const hora = (t) => new Date(t).toLocaleTimeString("pt-BR");
  const LS = {
    get(k, d) {
      try { const v = localStorage.getItem("bora." + k); return v ? JSON.parse(v) : d; } catch { return d; }
    },
    set(k, v) {
      try { localStorage.setItem("bora." + k, JSON.stringify(v)); } catch { /* armazenamento indisponível */ }
    },
    del(k) { try { localStorage.removeItem("bora." + k); } catch { /* idem */ } },
  };

  async function api(method, path, body) {
    const r = await fetch(path, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const isJson = (r.headers.get("content-type") || "").includes("json");
    const data = isJson ? await r.json() : await r.text();
    if (!r.ok) throw new Error((data && data.erro) || `Erro ${r.status}`);
    return data;
  }

  let toastTimer;
  function toast(msg, error = false) {
    const t = $("#toast");
    t.textContent = msg;
    t.className = "toast" + (error ? " error" : "");
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), error ? 6000 : 3500);
  }

  const CLAIM_LABEL = {
    nome: "Nome completo",
    cpf: "CPF",
    data_nascimento: "Data de nascimento",
    instituicao: "Instituição de ensino",
    matricula: "Matrícula",
    categoria: "Categoria",
    beneficio: "Benefício",
  };
  const REQUIRED = ["categoria", "beneficio"];
  const EXEMPLOS = {
    idoso: { nome: "Raimunda Ferreira da Silva", cpf: "123.456.789-09", data_nascimento: "1957-03-14" },
    estudante: { nome: "João Pedro Monteiro", cpf: "987.654.321-00", instituicao: "UFPA", matricula: "202312345" },
  };
  const TIPOS = {
    idoso: { titulo: "Gratuidade", cat: "Pessoa idosa", resumo: "A partir de 65 anos · passagem grátis" },
    estudante: { titulo: "Meia-passagem", cat: "Estudante", resumo: "Matrícula ativa · paga metade" },
  };

  const DID_ABI = ["function createDid(string,bytes32,string)", "function isActive(string) view returns (bool)"];
  const REV_ABI = ["function getStatus(bytes32,uint256) view returns (uint8)"];
  const STATUS = ["VÁLIDA", "REVOGADA", "SUSPENSA"];

  // ── estado ───────────────────────────────────────────────────────────────
  const state = {
    cfg: null,
    provider: null,
    wallet: null,
    did: null,
    creds: LS.get("creds", []),
    pending: LS.get("pending", []),
    progress: LS.get("progress", {}),
    statuses: {},
    screen: "home",
    present: null,
    tab: "emissor",
    validator: { modal: "BUS", offline: false, last: null, busy: false, sync: null, history: [] },
    issuer: { reqs: [], creds: [], sig: "", motivos: {}, lastTx: {} },
    net: { block: null, events: [], seen: new Set(), info: null, sig: "" },
  };

  function mark(step) {
    if (!state.progress[step]) {
      state.progress[step] = true;
      LS.set("progress", state.progress);
      renderJourney();
    }
  }

  // ── jornada ──────────────────────────────────────────────────────────────
  const STEPS = [
    { k: "wallet", t: "Criar carteira", who: "Passageiro", go: "wallet" },
    { k: "requested", t: "Pedir credencial", who: "Passageiro", go: "wallet" },
    { k: "issued", t: "Aprovar e emitir", who: "Emissor", go: "emissor" },
    { k: "presented", t: "Apresentar no embarque", who: "Passageiro", go: "wallet" },
    { k: "validated", t: "Validar embarque", who: "Validador", go: "validador" },
    { k: "revoked", t: "Revogar e tentar de novo", who: "Emissor e validador", go: "emissor" },
  ];
  function renderJourney() {
    const firstOpen = STEPS.findIndex((s) => !state.progress[s.k]);
    $("#journey").innerHTML = STEPS.map((s, i) => {
      const cls = state.progress[s.k] ? "done" : i === firstOpen ? "now" : "";
      return `<li class="${cls}"><button data-go="${s.go}" ${i === firstOpen ? 'aria-current="step"' : ""}>
        <span class="n">${i + 1}</span>${esc(s.t)}<span class="who">${esc(s.who)}${state.progress[s.k] ? " · feito" : ""}</span>
      </button></li>`;
    }).join("");
  }
  $("#journey").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-go]");
    if (!b) return;
    if (b.dataset.go === "wallet") $("#wallet").scrollIntoView({ behavior: "smooth", block: "center" });
    else selectTab(b.dataset.go);
  });

  // ── abas ─────────────────────────────────────────────────────────────────
  const TABS = ["emissor", "validador", "rede"];
  function selectTab(name) {
    state.tab = name;
    for (const t of TABS) {
      $(`#tab-${t}`).setAttribute("aria-selected", String(t === name));
      $(`#tab-${t}`).tabIndex = t === name ? 0 : -1;
      $(`#panel-${t}`).hidden = t !== name;
    }
    if (name === "rede") refreshNetwork(true);
    if (name === "emissor") refreshIssuer(true);
    if (name === "validador") renderValidator();
  }
  for (const t of TABS) $(`#tab-${t}`).addEventListener("click", () => selectTab(t));
  $(".tabs").addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    const i = TABS.indexOf(state.tab) + (e.key === "ArrowRight" ? 1 : -1);
    const next = TABS[(i + TABS.length) % TABS.length];
    selectTab(next);
    $(`#tab-${next}`).focus();
  });

  // ── CARTEIRA ─────────────────────────────────────────────────────────────
  const W = () => $("#wallet");

  function renderWallet() {
    if (!state.wallet) return renderOnboarding();
    if (state.screen === "request") return renderRequest();
    if (state.screen === "present") return renderPresent();
    if (state.screen === "data") return renderData();
    return renderHome();
  }

  function renderOnboarding(log) {
    W().innerHTML = `
      <h1 class="w-title">Sua carteira de transporte</h1>
      <p class="w-lead">Guarde aqui a sua credencial de gratuidade ou meia-passagem e mostre no embarque. Seus dados ficam só neste celular.</p>
      ${log ? `<ul class="steps-log">${log}</ul>` : ""}
      <button class="btn" id="btnCreate" ${log ? "disabled" : ""}>Criar minha carteira</button>
      <p class="hint" style="margin-top:14px">Ao criar, o celular gera uma chave só sua e registra um identificador (DID) na rede Bora.ID. Nenhum dado pessoal vai para a blockchain.</p>`;
    const b = $("#btnCreate");
    if (b && !log) b.onclick = createWallet;
  }

  async function createWallet() {
    const items = [
      "Gerando a sua chave neste aparelho",
      "Preparando a sua conta na rede",
      "Registrando o seu DID na blockchain",
    ];
    const show = (done, extra = "") =>
      renderOnboarding(
        items.map((t, i) => `<li class="${i < done ? "done" : ""}"><span class="tick">${i < done ? "✓" : i === done ? "…" : ""}</span>${esc(t)}</li>`).join("") + extra
      );
    try {
      show(0);
      const w = ethers.Wallet.createRandom().connect(state.provider);
      const did = `did:bora:${w.address}`;
      const doc = {
        "@context": ["https://www.w3.org/ns/did/v1"],
        id: did,
        controller: did,
        verificationMethod: [
          {
            id: `${did}#key-1`,
            type: "EcdsaSecp256k1RecoveryMethod2020",
            controller: did,
            blockchainAccountId: `eip155:${state.cfg.chainId}:${w.address}`,
          },
        ],
        authentication: [`${did}#key-1`],
      };
      show(1);
      await api("POST", "/api/faucet", { address: w.address });
      await api("POST", "/api/did-docs", { did, document: doc });
      show(2);
      const reg = new ethers.Contract(state.cfg.didRegistry, DID_ABI, w);
      const tx = await reg.createDid(did, ethers.keccak256(ethers.toUtf8Bytes(JSON.stringify(doc))), `${location.origin}/did/${did}`);
      const rcpt = await tx.wait();
      LS.set("wallet", { privateKey: w.privateKey, address: w.address, did, chainId: state.cfg.chainId });
      state.wallet = w;
      state.did = did;
      state.creds = [];
      state.pending = [];
      LS.set("creds", []);
      LS.set("pending", []);
      mark("wallet");
      show(3, `<li class="done"><span class="tick"></span><span>Bloco ${rcpt.blockNumber} · <span class="mono">${esc(short(rcpt.hash, 8))}</span></span></li>`);
      toast("Carteira criada e DID registrado na rede");
      setTimeout(() => { state.screen = "home"; renderWallet(); }, 1400);
    } catch (e) {
      toast("Não foi possível criar a carteira: " + e.message, true);
      renderOnboarding();
    }
  }

  function wavesSvg() {
    return `<svg class="waves" viewBox="0 0 400 120" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 40 C60 20 110 60 170 40 S280 20 340 40 400 50 400 50" stroke="#fff" stroke-width="2" fill="none"/>
      <path d="M0 62 C70 42 120 82 180 62 S290 42 350 62 400 70 400 70" stroke="#fff" stroke-width="2" fill="none"/>
      <path d="M0 84 C80 64 130 104 190 84 S300 64 360 84 400 92 400 92" stroke="#fff" stroke-width="2" fill="none"/>
      <path d="M0 106 C90 86 140 126 200 106 S310 86 370 106 400 114 400 114" stroke="#fff" stroke-width="2" fill="none"/>
    </svg>`;
  }

  function credInfo(c) {
    const i = SD.inspect(c.credential);
    return { ...i, key: i.payload.status.status_list.idx, tipo: c.tipo };
  }

  function renderHome() {
    const cards = state.creds
      .map((c, n) => {
        const i = credInfo(c);
        const st = state.statuses[i.key] || "…";
        const t = TIPOS[c.tipo];
        const nome = (i.claims.nome || "").split(" ");
        return `<article class="pass ${c.tipo} ${st === "REVOGADA" ? "revogada" : st === "SUSPENSA" ? "suspensa" : ""}" aria-label="Credencial ${esc(t.titulo)}">
          ${wavesSvg()}
          <div class="p-top"><span class="p-brand">Bora.ID · Belém</span><span class="pill ${esc(st)}">${esc(st === "…" ? "conferindo" : st.toLowerCase())}</span></div>
          <div class="p-benefit">${esc(t.titulo)}</div>
          <div class="p-cat">${esc(t.cat)}</div>
          <div class="p-foot">
            <div>Titular<b>${esc(nome[0] + (nome.length > 1 ? " " + nome[nome.length - 1] : ""))}</b></div>
            <div style="text-align:right">Válida até<b>${new Date(i.payload.exp * 1000).toLocaleDateString("pt-BR")}</b></div>
          </div>
        </article>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:-2px 0 22px">
          <button class="btn" data-present="${n}" ${st !== "VÁLIDA" ? "" : ""}>Apresentar</button>
          <button class="btn quiet" data-data="${n}">Meus dados</button>
        </div>`;
      })
      .join("");

    const pend = state.pending
      .map(
        (p) => `<div class="pending ${p.status === "recusada" ? "recusada" : ""}">
          <b>${esc(TIPOS[p.tipo].titulo)} · ${esc(TIPOS[p.tipo].cat)}</b><br/>
          ${p.status === "recusada"
            ? `Pedido recusado: ${esc(p.motivo || "")} <button class="link" data-dismiss="${esc(p.id)}">Remover</button>`
            : "Pedido enviado. Aguardando a análise do emissor."}
        </div>`
      )
      .join("");

    W().innerHTML = `
      <div class="w-bar"><span class="did-chip" title="${esc(state.did)}">DID <span class="mono">${esc(short(state.did.replace("did:bora:", ""), 4))}</span></span>
        <button class="link" id="btnReset">Apagar carteira</button></div>
      <h1 class="w-title">Minhas credenciais</h1>
      ${cards || pend ? "" : `<p class="w-lead">Você ainda não tem credencial. Peça a sua gratuidade ou meia-passagem — leva menos de um minuto.</p>`}
      ${pend}${cards}
      <button class="btn ${state.creds.length ? "quiet" : ""}" id="btnRequest">Pedir credencial</button>`;

    $("#btnRequest").onclick = () => { state.screen = "request"; renderWallet(); };
    $("#btnReset").onclick = () => {
      if (!confirm("Apagar a carteira deste navegador? As credenciais guardadas aqui serão perdidas.")) return;
      for (const k of ["wallet", "creds", "pending", "progress"]) LS.del(k);
      state.wallet = null; state.did = null; state.creds = []; state.pending = []; state.progress = {};
      renderJourney(); renderWallet();
    };
    W().querySelectorAll("[data-present]").forEach((b) => (b.onclick = () => startPresent(Number(b.dataset.present))));
    W().querySelectorAll("[data-data]").forEach((b) => (b.onclick = () => { state.screen = "data"; state.dataIdx = Number(b.dataset.data); renderWallet(); }));
    W().querySelectorAll("[data-dismiss]").forEach((b) => (b.onclick = () => {
      state.pending = state.pending.filter((p) => p.id !== b.dataset.dismiss);
      LS.set("pending", state.pending); renderWallet();
    }));
  }

  function renderRequest(tipo = state.reqTipo || "idoso") {
    state.reqTipo = tipo;
    const f = (id, label, type = "text", extra = "") =>
      `<label class="field"><span>${label}</span><input name="${id}" type="${type}" required ${extra}/></label>`;
    W().innerHTML = `
      <div class="w-bar"><button class="back" id="btnBack">‹ Voltar</button></div>
      <h1 class="w-title">Pedir credencial</h1>
      <p class="w-lead">Os dados vão só para o emissor conferir. Depois da emissão, ele guarda apenas um resumo mascarado.</p>
      <form id="reqForm">
        <div class="seg" role="radiogroup" aria-label="Tipo de credencial">
          ${Object.entries(TIPOS).map(([k, t]) => `<label><input type="radio" name="tipo" value="${k}" ${k === tipo ? "checked" : ""}/><b>${t.titulo}</b><small>${t.resumo}</small></label>`).join("")}
        </div>
        ${f("nome", "Nome completo", "text", 'autocomplete="name"')}
        ${f("cpf", "CPF", "text", 'inputmode="numeric" placeholder="000.000.000-00"')}
        ${tipo === "idoso"
          ? f("data_nascimento", "Data de nascimento", "date")
          : f("instituicao", "Instituição de ensino") + f("matricula", "Número de matrícula", "text", 'inputmode="numeric"')}
        <p class="hint"><button type="button" class="link" id="btnFill">Preencher com um exemplo</button></p>
        <button class="btn" type="submit">Enviar pedido</button>
      </form>`;
    $("#btnBack").onclick = () => { state.screen = "home"; renderWallet(); };
    $("#reqForm").querySelectorAll('input[name="tipo"]').forEach((r) => (r.onchange = () => renderRequest(r.value)));
    $("#btnFill").onclick = () => {
      for (const [k, v] of Object.entries(EXEMPLOS[tipo])) $(`#reqForm [name="${k}"]`).value = v;
    };
    $("#reqForm").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const dados = {};
      for (const [k, v] of fd.entries()) if (k !== "tipo") dados[k] = String(v).trim();
      const btn = e.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const r = await api("POST", "/api/requests", { did: state.did, holderAddress: state.wallet.address, tipo, dados });
        state.pending.push({ id: r.id, tipo, status: "pendente" });
        LS.set("pending", state.pending);
        mark("requested");
        toast("Pedido enviado ao emissor");
        state.screen = "home";
        renderWallet();
        refreshIssuer(true);
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
      }
    };
  }

  function renderData() {
    const c = state.creds[state.dataIdx];
    if (!c) { state.screen = "home"; return renderWallet(); }
    const i = credInfo(c);
    W().innerHTML = `
      <div class="w-bar"><button class="back" id="btnBack">‹ Voltar</button></div>
      <h1 class="w-title">Dados guardados neste celular</h1>
      <p class="w-lead">Estes dados não estão na blockchain nem no validador. Você escolhe o que mostrar em cada embarque.</p>
      <dl class="kv">
        ${i.disclosures.map((d) => `<dt>${esc(CLAIM_LABEL[d.name] || d.name)}</dt><dd>${esc(d.value)}</dd>`).join("")}
      </dl>
      <p class="w-section">Registro na blockchain</p>
      <dl class="kv">
        <dt>Emissor</dt><dd class="mono">${esc(i.payload.iss)}</dd>
        <dt>Seu DID</dt><dd class="mono">${esc(i.payload.sub)}</dd>
        <dt>Índice</dt><dd>${esc(i.key)} na lista de revogação</dd>
        <dt>Situação</dt><dd><span class="pill ${esc(state.statuses[i.key] || "")}">${esc((state.statuses[i.key] || "conferindo").toLowerCase())}</span></dd>
      </dl>`;
    $("#btnBack").onclick = () => { state.screen = "home"; renderWallet(); };
  }

  async function startPresent(n) {
    state.present = { n, reveal: new Set(REQUIRED), challenge: null, vp: null, qr: "" };
    state.screen = "present";
    await newChallenge();
    mark("presented");
  }

  async function newChallenge() {
    const p = state.present;
    p.challenge = await api("GET", `/api/verify/challenge?modal=${state.validator.modal}`);
    p.expiresAt = Date.now() + p.challenge.expiraEm * 1000;
    await buildPresentation();
  }

  async function buildPresentation() {
    const p = state.present;
    const c = state.creds[p.n];
    p.vp = SD.present(c.credential, state.wallet.signingKey, {
      reveal: [...p.reveal],
      nonce: p.challenge.nonce,
      aud: p.challenge.aud,
    });
    p.qr = await api("POST", "/api/qr", { data: p.vp });
    renderWallet();
  }

  function renderPresent() {
    const p = state.present;
    const c = state.creds[p.n];
    const i = credInfo(c);
    const modal = state.cfg.modais.find((m) => m.id === state.validator.modal);
    const left = Math.max(0, Math.round((p.expiresAt - Date.now()) / 1000));
    W().innerHTML = `
      <div class="w-bar"><button class="back" id="btnBack">‹ Voltar</button><span class="did-chip">${esc(modal.nome)}</span></div>
      <h1 class="w-title">Mostre ao validador</h1>
      <div class="qr-box">
        ${left > 0 ? p.qr : `<p style="padding:60px 10px;color:var(--muted)">QR expirado. Gere outro para embarcar.</p>`}
        <div class="qr-meta"><span>Vale uma vez</span><span id="qrLeft">${left > 0 ? `expira em ${left}s` : "expirado"}</span></div>
      </div>
      <p class="w-section">O que o validador vai ver</p>
      <ul class="reveal">
        ${[...i.disclosures].sort((a, b) => REQUIRED.includes(b.name) - REQUIRED.includes(a.name)).map((d) => {
          const req = REQUIRED.includes(d.name);
          return `<li><div>${esc(CLAIM_LABEL[d.name] || d.name)}<small>${req ? "exigido para o benefício" : p.reveal.has(d.name) ? esc(d.value) : "oculto"}</small></div>
            <span class="switch"><input type="checkbox" data-claim="${esc(d.name)}" aria-label="Mostrar ${esc(CLAIM_LABEL[d.name] || d.name)}" ${p.reveal.has(d.name) ? "checked" : ""} ${req ? "disabled" : ""}/><i></i></span></li>`;
        }).join("")}
      </ul>
      ${left > 0
        ? `<button class="btn" id="btnTap">Aproximar do validador</button>`
        : `<button class="btn" id="btnNew">Gerar novo QR</button>`}
      <p class="hint" style="margin-top:12px">Na demonstração, “aproximar” entrega o QR ao validador ao lado, como faria o NFC ou a câmera do ônibus.</p>`;
    $("#btnBack").onclick = () => { state.screen = "home"; state.present = null; renderWallet(); };
    W().querySelectorAll("[data-claim]").forEach((cb) => (cb.onchange = () => {
      cb.checked ? p.reveal.add(cb.dataset.claim) : p.reveal.delete(cb.dataset.claim);
      buildPresentation();
    }));
    if ($("#btnTap")) $("#btnTap").onclick = () => sendToValidator(p.vp);
    if ($("#btnNew")) $("#btnNew").onclick = newChallenge;
  }

  setInterval(() => {
    if (state.screen !== "present" || !state.present) return;
    const left = Math.max(0, Math.round((state.present.expiresAt - Date.now()) / 1000));
    const el = $("#qrLeft");
    if (left === 0 && el && el.textContent !== "expirado") renderWallet();
    else if (el && left > 0) el.textContent = `expira em ${left}s`;
  }, 1000);

  // busca credenciais aprovadas
  async function pollPending() {
    if (!state.wallet) return;
    let changed = false;
    for (const p of state.pending) {
      if (p.status === "recusada") continue;
      try {
        const r = await api("GET", `/api/requests/${p.id}?holder=${state.wallet.address}`);
        if (r.credencial) {
          // confere a assinatura do emissor antes de guardar
          const v = SD.verifyCrypto(r.credencial);
          if (v.issuerAddress !== state.cfg.issuer.endereco) throw new Error("assinatura do emissor não confere");
          state.creds.unshift({ credential: r.credencial, tipo: p.tipo, requestId: p.id, recebidaEm: Date.now() });
          p.status = "emitida";
          changed = true;
          mark("issued");
          toast("Credencial recebida e guardada na carteira");
        } else if (r.status === "recusada") {
          p.status = "recusada";
          p.motivo = r.motivo;
          changed = true;
        } else if (r.status === "emitida" && !r.credencial) {
          p.status = "emitida"; // já entregue antes
          changed = true;
        }
      } catch (e) {
        if (/não encontrado/.test(e.message)) { p.status = "recusada"; p.motivo = "pedido não existe mais (serviço reiniciado)"; changed = true; }
      }
    }
    if (changed) {
      state.pending = state.pending.filter((p) => p.status !== "emitida");
      LS.set("pending", state.pending);
      LS.set("creds", state.creds);
      await pollStatuses();
      if (state.screen === "home") renderWallet();
    }
  }

  // situação de cada credencial, lida direto da blockchain pela carteira
  async function pollStatuses() {
    let changed = false;
    for (const c of state.creds) {
      const i = credInfo(c);
      const [, , , addr, listId] = i.payload.status.status_list.uri.split(":");
      try {
        const rev = new ethers.Contract(addr, REV_ABI, state.provider);
        const st = STATUS[Number(await rev.getStatus(listId, i.key))];
        if (state.statuses[i.key] !== st) { state.statuses[i.key] = st; changed = true; }
      } catch { /* rede indisponível */ }
    }
    if (changed && (state.screen === "home" || state.screen === "data")) renderWallet();
  }

  // ── EMISSOR ──────────────────────────────────────────────────────────────
  async function refreshIssuer(force = false) {
    try {
      const [reqs, creds] = await Promise.all([api("GET", "/api/requests"), api("GET", "/api/credentials")]);
      const sig = JSON.stringify([reqs, creds]);
      if (!force && sig === state.issuer.sig) return;
      Object.assign(state.issuer, { reqs, creds, sig });
      renderIssuer();
    } catch { /* tenta de novo no próximo ciclo */ }
  }

  function renderIssuer() {
    const { reqs, creds, lastTx } = state.issuer;
    const pend = reqs.filter((r) => r.status === "pendente");
    const done = reqs.filter((r) => r.status !== "pendente").slice(0, 6);
    const reqCard = (r) => {
      const t = TIPOS[r.tipo];
      const d = r.dados;
      const detalhes = d
        ? r.tipo === "idoso"
          ? `CPF ${esc(d.cpf)} · nascimento ${esc(new Date(d.data_nascimento + "T12:00").toLocaleDateString("pt-BR"))}`
          : `CPF ${esc(d.cpf)} · ${esc(d.instituicao)}, matrícula ${esc(d.matricula)}`
        : esc(r.resumo || "");
      return `<div class="req">
        <div>
          <h4>${esc(d ? d.nome : r.resumo)}</h4>
          <div class="meta">${esc(t.titulo)} · ${esc(t.cat)}${d ? ` — ${detalhes}` : ""}</div>
          <div class="meta">DID <span class="mono">${esc(short(r.did, 8))}</span></div>
          ${r.status === "pendente"
            ? `<div class="rule ${r.elegibilidade.ok ? "ok" : "no"}">${r.elegibilidade.ok ? "✓ Elegível" : "✗ Não elegível"}: ${esc(r.elegibilidade.regra)}</div>`
            : r.status === "emitida"
              ? `<div class="rule ok">Emitida · índice ${esc(r.indice)}${lastTx[r.id] ? ` · bloco ${esc(lastTx[r.id].bloco)} · <span class="mono">${esc(short(lastTx[r.id].tx, 6))}</span>` : ""} · dados pessoais descartados</div>`
              : `<div class="rule no">Recusada: ${esc(r.motivo)}</div>`}
        </div>
        ${r.status === "pendente"
          ? `<div class="actions">
              <button class="btn ok small" data-approve="${esc(r.id)}" ${r.elegibilidade.ok ? "" : "disabled"}>Aprovar e emitir</button>
              <button class="btn danger small" data-reject="${esc(r.id)}">Recusar</button>
            </div>`
          : ""}
      </div>`;
    };

    $("#panel-emissor").innerHTML = `
      <div class="p-head">
        <div>
          <h2>${esc(state.cfg.issuer.nome)}</h2>
          <p>Confere os pedidos, emite a credencial assinada e cuida da revogação. A chave de assinatura <span class="mono">${esc(short(state.cfg.issuer.endereco))}</span> está registrada na blockchain — é com ela que o validador confere cada credencial.</p>
        </div>
      </div>
      <h3 class="p-sub">Pedidos aguardando análise</h3>
      ${pend.length ? pend.map(reqCard).join("") : `<p class="empty">Nenhum pedido agora. Peça uma credencial pelo celular ao lado.</p>`}
      ${done.length ? `<h3 class="p-sub">Analisados recentemente</h3>${done.map(reqCard).join("")}` : ""}
      <h3 class="p-sub">Credenciais emitidas</h3>
      ${creds.length
        ? `<table>
            <thead><tr><th>Índice</th><th>Credencial</th><th>Titular</th><th>Situação na rede</th><th></th></tr></thead>
            <tbody>${creds.map((c) => `<tr>
              <td>${esc(c.indice)}</td>
              <td>${esc(TIPOS[c.tipo].titulo)}</td>
              <td class="who">${esc(c.resumo)}</td>
              <td><span class="pill ${esc(c.status)}">${esc(c.status.toLowerCase())}</span></td>
              <td class="actions">${c.status === "REVOGADA" ? `<span style="color:var(--muted)">revogação é definitiva</span>` : `
                <select data-motivo="${c.indice}" aria-label="Motivo">${Object.entries(state.cfg.motivos).map(([k, v]) => `<option value="${k}" ${state.issuer.motivos[c.indice] === k ? "selected" : ""}>${esc(v)}</option>`).join("")}</select>
                ${c.status === "SUSPENSA"
                  ? `<button class="btn quiet small" data-act="reativar" data-idx="${c.indice}">Reativar</button>`
                  : `<button class="btn quiet small" data-act="suspender" data-idx="${c.indice}">Suspender</button>`}
                <button class="btn danger small" data-act="revogar" data-idx="${c.indice}">Revogar</button>`}
              </td></tr>`).join("")}</tbody>
          </table>`
        : `<p class="empty">Nenhuma credencial emitida ainda.</p>`}`;

    const P = $("#panel-emissor");
    P.querySelectorAll("[data-approve]").forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      b.textContent = "Emitindo…";
      try {
        const r = await api("POST", `/api/requests/${b.dataset.approve}/approve`, {});
        state.issuer.lastTx[b.dataset.approve] = { tx: r.tx, bloco: r.bloco };
        toast(`Credencial emitida · índice ${r.indice} reservado no bloco ${r.bloco}`);
        await refreshIssuer(true);
        pollPending();
      } catch (e) { toast(e.message, true); b.disabled = false; b.textContent = "Aprovar e emitir"; }
    }));
    P.querySelectorAll("[data-reject]").forEach((b) => (b.onclick = async () => {
      const motivo = prompt("Motivo da recusa (vai para o passageiro):", "Documentação não confere");
      if (motivo === null) return;
      try { await api("POST", `/api/requests/${b.dataset.reject}/reject`, { motivo }); await refreshIssuer(true); pollPending(); }
      catch (e) { toast(e.message, true); }
    }));
    P.querySelectorAll("[data-motivo]").forEach((s) => (s.onchange = () => (state.issuer.motivos[s.dataset.motivo] = s.value)));
    P.querySelectorAll("[data-act]").forEach((b) => (b.onclick = async () => {
      const idx = b.dataset.idx;
      const acao = b.dataset.act;
      if (acao === "revogar" && !confirm(`Revogar a credencial de índice ${idx}? Não dá para desfazer.`)) return;
      b.disabled = true;
      try {
        const motivo = P.querySelector(`[data-motivo="${idx}"]`)?.value;
        const r = await api("POST", `/api/credentials/${idx}/${acao}`, { motivo });
        toast(`Índice ${idx}: ${r.status.toLowerCase()} na blockchain · snapshot publicado`);
        state.revokedAt = acao === "revogar" ? Date.now() : state.revokedAt;
        await refreshIssuer(true);
        pollStatuses();
      } catch (e) { toast(e.message, true); b.disabled = false; }
    }));
  }

  // ── VALIDADOR ────────────────────────────────────────────────────────────
  function sendToValidator(vp) {
    state.validator.input = vp;
    selectTab("validador");
    runVerify(vp);
  }

  async function runVerify(vp) {
    const v = state.validator;
    v.busy = true;
    renderValidator();
    try {
      const r = await api("POST", "/api/verify", { presentation: vp, modal: v.modal, offline: v.offline });
      v.last = r;
      v.fresh = true;
      if (r.aprovado) mark("validated");
      const failed = r.steps.find((s) => s.ok === false);
      if (failed && failed.id === "revogacao" && state.progress.validated) mark("revoked");
    } catch (e) {
      toast(e.message, true);
    }
    v.busy = false;
    await refreshValidatorState();
    renderValidator();
    if (state.screen === "present") { state.screen = "home"; state.present = null; renderWallet(); }
  }

  async function refreshValidatorState() {
    try {
      const s = await api("GET", "/api/validator/state");
      state.validator.sync = s;
    } catch { /* sem conexão com o serviço */ }
  }

  function renderValidator() {
    const v = state.validator;
    const r = v.last;
    const modal = state.cfg.modais.find((m) => m.id === v.modal);
    const sync = v.sync || {};
    const revealedRows = r
      ? Object.entries(r.revelado).map(([k, val]) => `<dt>${esc(CLAIM_LABEL[k] || k)}</dt><dd>${esc(val)}</dd>`).join("")
      : "";
    const failed = r && r.steps.find((s) => s.ok === false);

    $("#panel-validador").innerHTML = `
      <div class="p-head"><div>
        <h2>Validador embarcado</h2>
        <p>Confere a credencial em menos de 200 ms, sem ver dados pessoais. Funciona sem internet usando o último snapshot da rede.</p>
      </div></div>
      <div class="v-controls">
        <label class="field"><span>Veículo</span>
          <select id="vModal">${state.cfg.modais.map((m) => `<option value="${m.id}" ${m.id === v.modal ? "selected" : ""}>${esc(m.nome)} — ${esc(m.operadora)}</option>`).join("")}</select>
        </label>
        <label class="v-toggle"><span class="switch"><input type="checkbox" id="vOffline" ${v.offline ? "checked" : ""}/><i></i></span> Sem internet</label>
        <div>
          <button class="btn rio small" id="vSync">Sincronizar com a rede</button>
          <div class="v-sync">${sync.sincronizadoEm ? `Última: ${hora(sync.sincronizadoEm)}` : "Ainda não sincronizado"}${sync.subsidiosPendentes ? ` · ${sync.subsidiosPendentes} subsídio(s) na fila` : ""}</div>
        </div>
      </div>

      ${v.busy
        ? `<div class="waiting">Conferindo…</div>`
        : r
          ? `<div class="verdict ${r.aprovado ? "ok" : "no"} ${v.fresh ? "enter" : ""}" role="status">
              <div>
                <h3>${r.aprovado ? "Embarque liberado" : "Embarque negado"}</h3>
                <p>${r.aprovado
                  ? `${esc(r.revelado.categoria === "idoso" ? "Gratuidade — pessoa idosa" : "Meia-passagem — estudante")} · ${esc(r.modal)}${r.offline ? " · validado sem internet" : ""}`
                  : esc(failed ? failed.detalhe : "")}</p>
              </div>
              <div class="time"><b>${esc(r.decisaoMs.toFixed ? r.decisaoMs.toFixed(1) : r.decisaoMs)} ms</b>tempo da decisão</div>
            </div>
            <div class="seen">
              <div class="box">
                <h4>O que o validador recebeu</h4>
                ${revealedRows ? `<dl class="kv">${revealedRows}</dl>` : `<p class="empty">Nada legível.</p>`}
                <p class="hidden-count">${r.ocultos} campo(s) continuam ocultos — nome, CPF e demais dados não saíram do celular.</p>
                ${r.subsidio
                  ? `<h4 style="margin-top:18px">Subsídio</h4>
                     <p style="margin:0">${esc(r.subsidio.programa)}: <b>${esc(r.subsidio.status)}</b>${r.subsidio.valorCentavos ? ` · ${brl(r.subsidio.valorCentavos)} para a operadora` : ""}</p>
                     <p class="hidden-count">${r.subsidio.tx ? `Bloco ${esc(r.subsidio.bloco)} · <span class="mono">${esc(short(r.subsidio.tx, 6))}</span>` : esc(r.subsidio.detalhe || "")}</p>`
                  : ""}
              </div>
              <div class="box">
                <h4>Conferências</h4>
                <ul class="checks">${r.steps.map((s) => `<li class="${s.ok ? "ok" : s.ok === false ? "no" : "skip"}">
                  <span class="ic">${s.ok ? "✓" : s.ok === false ? "✗" : "–"}</span>
                  <span>${esc(s.label)}<small>${esc(s.detalhe || "")}</small></span>
                  <span class="src">${esc(s.fonte || "")}${s.ms !== undefined ? `<i>${esc(s.ms)} ms</i>` : ""}</span>
                </li>`).join("")}</ul>
              </div>
            </div>`
          : `<div class="waiting">Aguardando passageiro.<br/>No celular, toque em <b>Apresentar</b> e depois em <b>Aproximar do validador</b>.</div>`}

      <details>
        <summary>Colar uma apresentação manualmente</summary>
        <textarea id="vInput" rows="4" placeholder="Cole aqui o conteúdo do QR (formato SD-JWT)">${esc(v.manual || "")}</textarea>
        <p><button class="btn quiet small" id="vRun">Validar</button></p>
      </details>

      ${sync.historico && sync.historico.length
        ? `<h3 class="p-sub">Últimas validações</h3><ul class="history">${sync.historico.map((h) => `<li>
            <span class="${h.aprovado ? "h-ok" : "h-no"}">${h.aprovado ? "Liberado" : "Negado"}</span>
            <span>${hora(h.em)} · ${esc(h.modal)} · ${esc(h.decisaoMs)} ms${h.offline ? " · sem internet" : ""}</span>
            <span style="color:var(--muted)">${esc(h.motivo || "")}</span></li>`).join("")}</ul>`
        : ""}`;
    v.fresh = false;

    $("#vModal").onchange = (e) => {
      v.modal = e.target.value;
      if (state.screen === "present") newChallenge(); // o QR é para este validador
    };
    $("#vOffline").onchange = (e) => { v.offline = e.target.checked; };
    $("#vSync").onclick = async (e) => {
      e.target.disabled = true;
      try {
        const s = await api("POST", "/api/validator/sync", {});
        toast(`Validador sincronizado${s.subsidiosEnviados ? ` · ${s.subsidiosEnviados} subsídio(s) enviados` : ""}`);
      } catch (err) { toast(err.message, true); }
      await refreshValidatorState();
      renderValidator();
    };
    $("#vInput").oninput = (e) => (v.manual = e.target.value);
    $("#vRun").onclick = () => v.manual && runVerify(v.manual);
  }

  // ── REDE ─────────────────────────────────────────────────────────────────
  const fmtArg = (v) => {
    if (typeof v === "string" && /^0x[0-9a-fA-F]{40,}$/.test(v)) return `<span class="mono">${esc(short(v, 5))}</span>`;
    if (Array.isArray(v)) return esc(`[${v.length}]`);
    return esc(String(v).length > 48 ? String(v).slice(0, 46) + "…" : v);
  };
  const ARG_HIDE = new Set(["timestamp"]);

  async function refreshNetwork(force = false) {
    try {
      const [ev, info] = await Promise.all([api("GET", "/api/events?limit=40"), api("GET", "/api/network")]);
      const sig = ev.bloco + ":" + ev.eventos.length + ":" + JSON.stringify(info.subsidios);
      if (!force && sig === state.net.sig) return;
      state.net.sig = sig;
      state.net.events = ev.eventos;
      state.net.info = info;
      renderNetwork();
    } catch { /* tenta de novo */ }
  }

  function renderNetwork() {
    const { events, info, seen } = state.net;
    if (!info) return;
    const rows = events.map((e) => {
      const key = e.tx + ":" + e.idx;
      const fresh = seen.size && !seen.has(key);
      seen.add(key);
      const args = Object.entries(e.args).filter(([k]) => !ARG_HIDE.has(k)).map(([k, v]) => `${esc(k)}: <b>${fmtArg(v)}</b>`).join(" · ");
      return `<tr class="${fresh ? "fresh" : ""}"><td>${e.bloco}</td><td>${esc(e.contrato)}</td><td class="ev-name">${esc(e.evento)}</td><td class="args">${args}</td><td class="mono">${esc(short(e.tx, 4))}</td></tr>`;
    }).join("");
    const subs = info.subsidios;
    $("#panel-rede").innerHTML = `
      <div class="p-head"><div>
        <h2>Rede blockchain</h2>
        <p>Rede EVM local (${info.chainId === 1337 ? "nó Hardhat" : "chainId " + info.chainId}) com os contratos Bora.ID implantados. A mesma implantação roda em Hyperledger Besu.</p>
      </div></div>
      <div class="stats">
        <div class="stat">Rede<b>${esc(info.chainId)}</b>chainId</div>
        <div class="stat">Bloco atual<b>${esc(info.bloco)}</b>cada transação gera um bloco</div>
        <div class="stat">Contratos<b>${Object.keys(info.contratos).length}</b>implantados</div>
        <div class="stat">Eventos recentes<b>${events.length}</b>registrados</div>
      </div>
      <p class="note">Tudo o que está gravado na blockchain aparece abaixo. Repare que não há nome, CPF nem data de nascimento — só DIDs, hashes, índices e contadores.</p>
      <h3 class="p-sub">Eventos ao vivo</h3>
      <div style="overflow-x:auto"><table class="feed">
        <thead><tr><th>Bloco</th><th>Contrato</th><th>Evento</th><th>Dados gravados</th><th>Transação</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="5">Sem eventos ainda.</td></tr>`}</tbody>
      </table></div>
      <h3 class="p-sub">Subsídios registrados</h3>
      ${subs.length
        ? `<table><thead><tr><th>Programa</th><th>Operadora</th><th>Modal</th><th>Embarques</th><th>A repassar</th></tr></thead>
           <tbody>${subs.map((s) => `<tr><td>${esc(s.programa)}</td><td>${esc(s.operadora)}</td><td>${esc(s.modal)}</td><td>${s.registradas}</td><td>${brl(s.valorCentavos)}</td></tr>`).join("")}</tbody></table>`
        : `<p class="empty">Nenhum embarque com subsídio ainda.</p>`}
      <h3 class="p-sub">Contratos implantados</h3>
      <dl class="kv">${Object.entries(info.contratos).map(([n, a]) => `<dt>${esc(n)}</dt><dd class="mono">${esc(a)}</dd>`).join("")}</dl>
      <h3 class="p-sub">Contas por papel</h3>
      <dl class="kv">${Object.entries(info.papeis).map(([n, a]) => `<dt>${esc(n)}</dt><dd class="mono">${esc(a)}</dd>`).join("")}</dl>`;
  }

  // ── status da rede no topo ───────────────────────────────────────────────
  async function pollBlock() {
    try {
      const b = await state.provider.getBlockNumber();
      state.net.block = b;
      $("#netStatus").className = "net on";
      $("#netText").textContent = `Rede local · chainId ${state.cfg.chainId} · bloco ${b}`;
    } catch {
      $("#netStatus").className = "net off";
      $("#netText").textContent = "Sem conexão com a rede";
    }
  }

  // ── inicialização ────────────────────────────────────────────────────────
  async function init() {
    try {
      state.cfg = await api("GET", "/api/config");
    } catch {
      $("#netText").textContent = "Serviço Bora.ID fora do ar — rode npm start";
      $("#netStatus").className = "net off";
      return;
    }
    state.provider = new ethers.JsonRpcProvider(location.origin + "/rpc", new ethers.Network("bora", state.cfg.chainId), {
      staticNetwork: true,
      cacheTimeout: -1,
    });
    state.provider.pollingInterval = 400;

    const saved = LS.get("wallet", null);
    if (saved && saved.chainId === state.cfg.chainId) {
      const reg = new ethers.Contract(state.cfg.didRegistry, DID_ABI, state.provider);
      let ativo = false;
      try { ativo = await reg.isActive(saved.did); } catch { /* rede fora */ }
      if (ativo) {
        state.wallet = new ethers.Wallet(saved.privateKey, state.provider);
        state.did = saved.did;
      } else {
        for (const k of ["wallet", "creds", "pending", "progress"]) LS.del(k);
        state.creds = []; state.pending = []; state.progress = {};
        toast("A rede foi reiniciada desde a última visita. Crie a carteira de novo.");
      }
    }

    renderJourney();
    renderWallet();
    selectTab("emissor");
    await Promise.all([pollBlock(), refreshValidatorState(), pollStatuses()]);
    renderValidator();

    setInterval(pollBlock, 2000);
    setInterval(pollPending, 1500);
    setInterval(pollStatuses, 3000);
    setInterval(() => state.tab === "emissor" && refreshIssuer(), 2500);
    setInterval(() => state.tab === "rede" && refreshNetwork(), 2500);
  }

  init();
})();
