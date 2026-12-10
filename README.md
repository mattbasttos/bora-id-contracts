# Bora.ID — Prova de Conceito (Smart Contracts)

> Camada de identidade digital descentralizada (**DID + Verifiable Credentials**) para mobilidade urbana, ancorada em **Hyperledger Besu / EVM**. Esta é a **PoC funcional e testável** que implementa os 15 Requisitos Funcionais (RF) e 14 Não-Funcionais (RNF) do projeto e demonstra os 6 fluxos de ponta a ponta.

Este pacote contém **10 contratos Solidity** integrados, **52 testes automatizados** (todos passando), a **rede local rodando com a carteira do passageiro**, os painéis do emissor e do validador, scripts de deploy, demonstração e desempenho, e a documentação de rastreabilidade.

---

## ▶ Demonstração ao vivo: rede + carteira (comece por aqui)

```bash
npm install
npm start
```

Abra **http://localhost:3000**. Um único comando sobe a rede blockchain local (nó EVM em `http://127.0.0.1:8545`), implanta os 10 contratos com o cenário de Belém e abre a demonstração com os três lados do triângulo de confiança na mesma tela:

| Lado | O que faz na tela | O que acontece na rede |
|---|---|---|
| **Celular do passageiro** (carteira) | cria a carteira, pede a credencial, guarda o cartão, escolhe o que mostrar e gera o QR | registra o DID (`DidRegistry.createDid`); a chave fica só no navegador |
| **Emissor** | confere a regra (65+ ou matrícula), aprova, suspende e revoga | reserva o índice (`reserveIndex`), revoga (`revoke`), audita (`AuditLog`) e publica o snapshot |
| **Validador do ônibus** | decide o embarque em < 200 ms, com ou sem internet | lê emissor, DID e revogação; registra o subsídio (`recordValidation`) |
| **Rede blockchain** | mostra bloco atual, contratos e todos os eventos gravados | prova que nenhum nome, CPF ou data de nascimento foi para a rede |

A faixa de etapas no topo guia a demonstração em 6 passos. A jornada completa do usuário fica em **http://localhost:3000/jornada.html**.

**Teste automático da demonstração** (com `npm start` rodando, em outro terminal):

```bash
npm run test:app     # 19 verificações: emissão, embarque, QR reutilizado, credencial copiada,
                     # dado inventado, revogação, modo sem internet e ausência de PII on-chain
```

**Como a credencial funciona:** formato SD-JWT com divulgação seletiva. Cada dado pessoal é uma "divulgação" separada; o validador só recebe as que o passageiro libera (por padrão, categoria e benefício). A assinatura do emissor (secp256k1) é conferida contra a chave registrada no `CredentialDefinitionRegistry`, e a do passageiro contra o dono do DID no `DidRegistry`. Cada QR responde a um desafio único do validador e vale uma vez. Código em `app/lib/sdjwt.js`.

**Sem internet:** se o compilador Solidity não puder ser baixado, o projeto usa o `solc-js` 0.8.24 instalado pelo npm automaticamente. As fontes da interface vêm do Google Fonts, mas a página abre normalmente sem elas.

**Rodando contra Hyperledger Besu** (não testado neste ambiente — o Docker não estava disponível):

```bash
docker run -p 8545:8545 hyperledger/besu:latest --network=dev --miner-enabled \
  --miner-coinbase=0xfe3b557e8fb62b89f4916b721be55ceb828dbd73 --min-gas-price=0 \
  --rpc-http-enabled --rpc-http-cors-origins="*" --host-allowlist="*"
# em outro terminal: conta pré-financiada da rede dev do Besu como TRUSTEE
TRUSTEE_KEY=0x8f2a55949038a9610f50fb23b5883af3b4ecb3c3bb792cbcefbd1542c692be63 npm run carteira
```

O serviço detecta que os contratos não existem naquela rede, implanta tudo e financia as contas de papel a partir do TRUSTEE. Outras chaves podem ser passadas por `GESTOR_KEY`, `EMISSOR_KEY`, `OPERADOR_KEY` e `RPC_URL`.

> Limites honestos da demo: a carteira é uma página web (não um app nativo), o emissor guarda os pedidos em memória (reiniciar o serviço os apaga) e o QR é entregue ao validador pela própria tela. O núcleo — contratos, assinaturas, revogação, subsídio — é o real.

---

## 1. O que você vai precisar instalar

| Ferramenta | Versão recomendada | Para quê |
|---|---|---|
| **Node.js** | ≥ 18 (testado em **22**) | runtime do Hardhat |
| **npm** | ≥ 9 (vem com o Node) | gerenciador de pacotes |
| **Git** | qualquer recente | clonar/versionar (opcional) |
| **Hyperledger Besu** | ≥ 24.x | **somente** para deploy em rede real (opcional) |

Todo o resto (Hardhat, ethers, OpenZeppelin, Chai) é instalado por `npm install`. **Você não precisa de Besu para rodar a PoC** — a rede local efêmera do Hardhat basta para compilar, testar e demonstrar.

### Instalação do projeto

```bash
# 1. Entre na pasta do projeto
cd bora-id-contracts

# 2. Instale as dependências
npm install

# 3. Compile os contratos
npm run compile
```

Se o passo 3 imprimir `Compiled 16 Solidity files successfully`, está tudo pronto.

---

## 2. Como rodar (os 3 comandos que importam)

```bash
npm test          # roda os 52 testes (unitários + integração + desempenho)
npm run demo      # executa os 6 fluxos ponta-a-ponta, com logs explicativos
npm run deploy:local   # faz o deploy completo e salva os endereços
npm run dashboard      # indexa os eventos e gera o painel operacional (RF10/RF14)
npm run benchmark      # mede gas, vazão e latência da rede (RNF05/06/08)
npm run gas            # roda os testes com relatório de gas por função
```

> `npm run demo` é a melhor forma de **ver o sistema funcionando**: ele cria atores (TRUSTEE, GESTOR, EMISSOR, validador, passageiro, prefeitura), faz onboarding da operadora, emite uma credencial, valida um embarque, registra subsídios, revoga por fraude e migra um cartão legado — imprimindo cada etapa com o RF/RNF correspondente.

### Painel operacional (RF10/RF14)

```bash
npm run dashboard         # 1) lê os eventos on-chain e gera dashboard/data.js (+ relatório no terminal)
# 2) abra dashboard/index.html no navegador
```

O comando executa o **indexador** (`scripts/indexer.js`), que é o "C4. Monitoramento" da arquitetura: ele lê os eventos emitidos por todos os contratos, agrega em indicadores operacionais (**RF10**) e gera um relatório consumível pelo painel (**RF14**). O painel (`dashboard/index.html`) é **autocontido e offline** — sem dependências externas — e cada bloco é anotado com o evento-fonte e o requisito que atende, para facilitar a apresentação.

O cenário (operadoras, programas, modais, volumes) é definido em `scripts/scenario.config.js` e reflete a realidade de Belém: modais ônibus, BRT e barca (sem metrô); idoso com **gratuidade** e estudante com **meia-passagem**. Para customizar, veja [`docs/CUSTOMIZACAO.md`](docs/CUSTOMIZACAO.md).

### Testes de desempenho da rede (RNF05/RNF06/RNF08)

```bash
npm run benchmark    # custo (gas) por operação, vazão e latência + projeção Besu
npm run test:perf    # asserções de desempenho (guard de regressão de gas e O(1))
npm run gas          # relatório de gas por função, sobre toda a suíte de testes
```

O `benchmark` mede o gas de cada operação, projeta a vazão numa rede Besu real (a
partir do gas e do tempo de bloco), mede a latência de leitura `getStatus` e emite um
veredito sobre o **RNF08** (1.000 validações/min). Os parâmetros de repetição são
controlados por variáveis de ambiente:

```bash
BENCH_VALIDATIONS=1000 BENCH_BATCH=1,50,500,1000 BENCH_READS=5000 npm run benchmark
```

Resultados típicos (rede local): `recordValidation` ≈ 78k gas → ~6.000 validações/min
projetadas na Besu (folga de ~6× sobre o RNF08); `getStatus` ≈ 0,5 ms por leitura
(bem abaixo dos 200 ms do RNF05); `batchRevoke` cai de ~60k para ~4.600 gas/credencial
em lotes grandes. O benchmark salva `benchmark/results.json`.

O `test:perf` transforma isso em **asserções** que falham se uma mudança futura
encarecer uma operação além do teto — útil como guard de regressão no CI.

---

## 3. Estrutura de pastas

```
bora-id-contracts/
├── contracts/
│   ├── libraries/
│   │   └── Roles.sol                       # constantes dos 4 papéis
│   ├── interfaces/
│   │   ├── IRoleControl.sol
│   │   ├── IDidRegistry.sol
│   │   └── IRevocationRegistry.sol
│   ├── auth/
│   │   ├── RoleControl.sol                 # RF01, RF11 — hierarquia de papéis
│   │   └── AccessControl.sol               # base abstrata c/ modificadores
│   ├── did/
│   │   └── DidRegistry.sol                 # RF04, RF05 — âncora de DIDs
│   ├── credentials/
│   │   ├── SchemaRegistry.sol              # RF02, RF13 — esquemas plugáveis
│   │   ├── CredentialDefinitionRegistry.sol# RF02 — liga esquema+lista+chave
│   │   └── RevocationRegistry.sol          # RF03/06/07/08 — StatusList2021 bitmap
│   ├── issuers/
│   │   └── IssuerRegistry.sol              # RF01, RF13 — cadastro de operadoras
│   ├── subsidies/
│   │   └── SubsidyManager.sol              # RF09, RF15 — subsídios e rateio
│   ├── audit/
│   │   └── AuditLog.sol                    # RNF11 — eventos auditáveis
│   └── legacy/
│       └── LegacyMappingRegistry.sol       # RF12 — bridge p/ bilhetagem legada
├── scripts/
│   ├── deploy.js                           # deploy + wiring de todos os contratos
│   ├── demo.js                             # demonstração dos 6 fluxos
│   ├── indexer.js                          # RF10/RF14 — indexa eventos → dashboard/data.js
│   ├── scenario.config.js                  # cenário editável (operadoras, programas, modais)
│   └── benchmark.js                        # desempenho: gas, vazão, latência (RNF05/06/08)
├── dashboard/
│   ├── index.html                          # painel operacional autocontido (RF10/RF14)
│   └── data.js                             # gerado por scripts/indexer.js
├── benchmark/
│   └── results.json                        # gerado por scripts/benchmark.js
├── test/
│   ├── RoleControl.test.js
│   ├── DidRegistry.test.js
│   ├── RevocationRegistry.test.js
│   ├── SubsidyManager.test.js
│   ├── Credentials.test.js                 # Schema, CredDef, Issuer, Legacy, Audit
│   └── Integration.test.js                 # os 6 fluxos juntos + verificação off-chain
├── docs/
│   ├── ARCHITECTURE.md
│   ├── REQUIREMENTS_MAPPING.md
│   ├── FLOWS.md
│   └── FUNCIONAMENTO.md                     # explicação do funcionamento (este pacote)
├── deployments/                            # gerado por deploy.js (endereços por rede)
├── hardhat.config.js
├── package.json
├── .env.example
└── README.md  (este arquivo)
```

---

## 4. Os 10 contratos e o que cada um faz

| Contrato | Papel no sistema | Requisitos |
|---|---|---|
| **RoleControl** | Hierarquia TRUSTEE → GESTOR → EMISSOR/OPERADOR | RF01, RF11, RNF04 |
| **AccessControl** | Base abstrata com modificadores `onlyRole` reutilizáveis | RNF04 |
| **DidRegistry** | Âncora on-chain de `did:bora:...` (só hash + URI, sem PII) | RF04, RF05, RNF02/03/12 |
| **IssuerRegistry** | Cadastro de operadoras emissoras + bitmask de modais | RF01, RF11, RF13 |
| **SchemaRegistry** | Esquemas de credencial (estudante, idoso, PCD…) | RF02, RF13 |
| **CredentialDefinitionRegistry** | Liga esquema + lista de revogação + chave pública | RF02 |
| **RevocationRegistry** | StatusList2021 em bitmap O(1) + snapshots assinados | RF03, RF06-08, RNF05/06/09 |
| **SubsidyManager** | Programas de subsídio, anti-fraude diário, rateio (`settle`) | RF09, RF15, RNF08 |
| **AuditLog** | Canal genérico de eventos auditáveis (indexáveis) | RF10, RNF11 |
| **LegacyMappingRegistry** | Mapeia cartão legado (hash salgado) → DID | RF12, RNF02 |

---

## 5. Como a integração acontece (visão de 1 minuto)

O **RoleControl** é o eixo de governança: ele é passado no construtor de todos os contratos administrativos, que herdam **AccessControl** e checam papéis a cada escrita. O **DidRegistry** é independente (qualquer wallet cria seu DID — autossoberania).

O fluxo central que conecta tudo:

```
GESTOR registra operadora (IssuerRegistry) ─▶ concede EMISSOR/OPERADOR (RoleControl)
   └─▶ EMISSOR cria esquema (SchemaRegistry) + lista (RevocationRegistry)
        └─▶ CredentialDefinitionRegistry amarra os dois + chave pública
             └─▶ Passageiro cria DID (DidRegistry)
                  └─▶ EMISSOR reserva índice na lista e assina a VC OFF-CHAIN
                       └─▶ Validador verifica assinatura local + status O(1) (RevocationRegistry)
                            └─▶ se elegível: SubsidyManager.recordValidation → settle
                                 └─▶ se fraude: RevocationRegistry.revoke + AuditLog
```

**Princípio inviolável (RNF02 / LGPD):** a blockchain nunca recebe CPF, nome, foto, matrícula ou o número do cartão. Apenas DIDs, hashes, status, políticas e mapeamentos. As credenciais com PII vivem **exclusivamente off-chain** na wallet do passageiro; o validador confere a assinatura localmente usando a chave pública ancorada na CredDef.

---

## 6. Deploy em Hyperledger Besu (opcional)

A PoC já roda sem Besu. Para publicar em uma rede Besu QBFT real:

```bash
# 1. Suba uma rede Besu QBFT (ver docs oficiais do Besu) expondo o RPC em :8545
# 2. Configure as variáveis de ambiente
cp .env.example .env
#    edite .env com BESU_RPC_URL, BESU_CHAIN_ID e DEPLOYER_PRIVATE_KEY

# 3. Deploy
npx hardhat run scripts/deploy.js --network besu
```

Como o código é Solidity/EVM puro (sem extensões proprietárias), o mesmo deploy funciona em Polygon, Optimism ou qualquer EVM (RNF13).

---

## 7. Resultado esperado dos testes

```
  45 passing (2s)
```

Cobrindo: hierarquia de papéis, controle de DID por controller, bitmap de revogação
(incluindo índices em slots > 256), anti-dupla-contagem de subsídios, rateio por
modal, validação de dependências entre esquema/lista/CredDef e os 6 fluxos integrados
com verificação criptográfica off-chain.

---

## 8. Próximos passos sugeridos (fora do escopo da PoC)

- **Subgraph (The Graph)** consumindo os eventos para os dashboards do RF10/RF14.
- **App mobile** (wallet do passageiro) emitindo/apresentando SD-JWT.
- **UpgradeControl** (proxy) caso se queira evolução de contratos sem redeploy (RNF14).
- **EIP-712** nas assinaturas de VC para tipagem estruturada (já previsto na arquitetura).

## Licença

Apache-2.0 (mesma do projeto-base `indy-besu`).
