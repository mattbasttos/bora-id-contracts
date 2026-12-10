// scripts/scenario.config.js
// ─────────────────────────────────────────────────────────────────────────────
// CONFIGURAÇÃO DO CENÁRIO OPERACIONAL (editável)
//
// Tudo que o indexador (scripts/indexer.js) e a demo populam vem DAQUI.
// Para mudar nomes, valores, operadoras, programas, modais ou volumes,
// edite este arquivo — NÃO é preciso mexer na lógica.
//
// >>> Guia rápido de edição em docs/CUSTOMIZACAO.md <<<
//
// Realidade modelada (Belém/PA, 2026):
//   - Modais reais: ônibus, BRT e barca (hidroviário). Belém NÃO possui metrô.
//   - Idoso  -> GRATUIDADE   (paga 0; programa repassa a tarifa cheia)
//   - Estudante -> MEIA_PASSAGEM (paga metade; programa repassa a outra metade)
// ─────────────────────────────────────────────────────────────────────────────

// Tarifa cheia de referência, em CENTAVOS (R$ 4,40 = 440).
const TARIFA_CHEIA = 440;

module.exports = {
  // Tarifa cheia usada para derivar repasses (apenas referência; pode editar)
  tarifaCheia: TARIFA_CHEIA,

  // ── OPERADORAS ───────────────────────────────────────────────────────────
  // `modais` aceita: "BUS", "BRT", "FERRY", "VLT", "TRAIN" (sem metrô).
  // `signerIndex` é o índice da conta (signer) que controla a operadora.
  operadoras: [
    {
      did: "did:bora:operadora:consorcio-belem",
      nome: "Consórcio Belém",
      cnpj: "05.058.426/0001-67",
      modais: ["BUS", "BRT"],
      signerIndex: 2,
    },
    {
      did: "did:bora:operadora:nova-belem",
      nome: "Nova Belém Transportes",
      cnpj: "04.890.123/0001-22",
      modais: ["BUS"],
      signerIndex: 3,
    },
    {
      did: "did:bora:operadora:hidroviario-belem",
      nome: "Hidroviário de Belém",
      cnpj: "08.345.678/0001-90",
      modais: ["FERRY"],
      signerIndex: 4,
    },
  ],

  // ── PROGRAMAS DE SUBSÍDIO ─────────────────────────────────────────────────
  // `tipo`: "GRATUIDADE" (repassa tarifa cheia) ou "MEIA_PASSAGEM" (repassa metade).
  // `repasse`: valor em centavos repassado por validação. Se omitido, é derivado
  //            da tarifa cheia (gratuidade = cheia; meia = metade).
  programas: [
    {
      nome: "Gratuidade Idoso 2026",
      tipo: "GRATUIDADE",
      // repasse: 440  // (derivado: tarifa cheia)
    },
    {
      nome: "Meia-Passagem Estudantil 2026",
      tipo: "MEIA_PASSAGEM",
      // repasse: 220  // (derivado: metade da tarifa)
    },
  ],

  // ── VOLUMES (quantos eventos gerar) ───────────────────────────────────────
  volumes: {
    // Credenciais emitidas (reserveIndex) por operadora — chave = did da operadora
    credenciaisPorOperadora: {
      "did:bora:operadora:consorcio-belem": 45,
      "did:bora:operadora:nova-belem": 22,
      "did:bora:operadora:hidroviario-belem": 12,
    },
    // DIDs de passageiros criados (amostra)
    passageiros: 20,
    // Mapeamentos de cartões legados migrados
    cartoesLegados: 12,

    // Validações elegíveis por (programa, operadora, modal).
    // Cada item: { programa, operadora (did), modal, quantidade }
    validacoes: [
      // Idoso (gratuidade)
      { programa: "Gratuidade Idoso 2026", operadora: "did:bora:operadora:consorcio-belem", modal: "BUS", quantidade: 34 },
      { programa: "Gratuidade Idoso 2026", operadora: "did:bora:operadora:consorcio-belem", modal: "BRT", quantidade: 12 },
      { programa: "Gratuidade Idoso 2026", operadora: "did:bora:operadora:nova-belem", modal: "BUS", quantidade: 19 },
      { programa: "Gratuidade Idoso 2026", operadora: "did:bora:operadora:hidroviario-belem", modal: "FERRY", quantidade: 7 },
      // Estudante (meia-passagem)
      { programa: "Meia-Passagem Estudantil 2026", operadora: "did:bora:operadora:consorcio-belem", modal: "BUS", quantidade: 41 },
      { programa: "Meia-Passagem Estudantil 2026", operadora: "did:bora:operadora:consorcio-belem", modal: "BRT", quantidade: 16 },
      { programa: "Meia-Passagem Estudantil 2026", operadora: "did:bora:operadora:nova-belem", modal: "BUS", quantidade: 28 },
      { programa: "Meia-Passagem Estudantil 2026", operadora: "did:bora:operadora:hidroviario-belem", modal: "FERRY", quantidade: 9 },
    ],

    // Revogações e suspensões (na lista da 1ª operadora) — para a trilha de auditoria
    revogarIndices: [3, 11, 27],
    suspenderIndices: [5, 9],

    // Eventos de auditoria { categoria, detalhe }
    auditoria: [
      { categoria: "FRAUDE", detalhe: "cartao clonado - indice 3" },
      { categoria: "FRAUDE", detalhe: "uso indevido - indice 11" },
      { categoria: "EMISSOR", detalhe: "auditoria mensal ok" },
    ],

    // Liquidações a executar (settle). Deixe um item de fora para mostrar "pendente".
    // Cada item: { programa, operadora (did), modal }
    liquidar: [
      { programa: "Gratuidade Idoso 2026", operadora: "did:bora:operadora:consorcio-belem", modal: "BUS" },
      { programa: "Gratuidade Idoso 2026", operadora: "did:bora:operadora:consorcio-belem", modal: "BRT" },
      { programa: "Gratuidade Idoso 2026", operadora: "did:bora:operadora:nova-belem", modal: "BUS" },
      { programa: "Meia-Passagem Estudantil 2026", operadora: "did:bora:operadora:consorcio-belem", modal: "BUS" },
      { programa: "Meia-Passagem Estudantil 2026", operadora: "did:bora:operadora:consorcio-belem", modal: "BRT" },
      { programa: "Meia-Passagem Estudantil 2026", operadora: "did:bora:operadora:nova-belem", modal: "BUS" },
      // Barca (idoso e estudante) fica PENDENTE de propósito → aparece no painel
    ],
  },
};
