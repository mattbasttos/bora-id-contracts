# Funcionamento do Bora.ID — Explicação da Prova de Conceito

Este documento explica **como o sistema funciona na prática**: o que cada peça faz,
como elas se integram e o que se observa ao rodar a demonstração. É a leitura
recomendada depois de instalar (veja o `README.md`).

---

## 1. Modelo mental em uma frase

> A blockchain é o **cartório de confiança** (quem pode emitir, qual o esquema, qual o
> status de revogação). A **credencial em si vive na wallet do passageiro** (off-chain),
> e a **validação do embarque é feita localmente** pelo validador — rápida e funcional
> mesmo sem internet.

Isso é o que permite atender, ao mesmo tempo: privacidade/LGPD (RNF02/12), latência
< 200 ms (RNF05), embarque < 2 s (RNF06) e resiliência offline (RNF09).

---

## 2. Os atores

| Ator | Papel on-chain | Papel no mundo real |
|---|---|---|
| **TRUSTEE** | `TRUSTEE` | Operador da rede (raiz da confiança) |
| **GESTOR** | `GESTOR` | Consórcio de transporte / poder público |
| **EMISSOR** | `EMISSOR` | Operadora que emite credenciais |
| **OPERADOR** | `OPERADOR` | Validador (catraca/ônibus) que registra subsídios |
| **Passageiro** | _nenhum_ | Dono do DID e da wallet (autossoberano) |
| **Prefeitura** | _pagador_ | Custeia o programa de subsídio |

A hierarquia é **validada em contrato**: o GESTOR não consegue criar outro GESTOR
(só o TRUSTEE pode), e um EMISSOR só existe se um GESTOR o tiver concedido.

---

## 3. Os 6 fluxos, explicados

### Fluxo 1 — Onboarding da operadora (RF01, RF11)
O TRUSTEE concede `GESTOR` ao consórcio. O GESTOR registra a operadora no
`IssuerRegistry` (com CNPJ — público por lei — e a **bitmask de modais**), e concede
os papéis `EMISSOR` e `OPERADOR`. A operadora então cria:
1. o **esquema** da credencial (`SchemaRegistry`) — só os *nomes* dos atributos;
2. a **lista de revogação** (`RevocationRegistry`, StatusList2021, capacidade de milhões);
3. a **definição de credencial** (`CredentialDefinitionRegistry`), que amarra esquema +
   lista + a **chave pública** usada para verificar assinaturas de VC.

### Fluxo 2 — Emissão da credencial (RF02, RF04, RF05)
O passageiro cria o próprio `did:bora:...` no `DidRegistry` (**autossoberania** — só ele
é o controller). A operadora reserva o **próximo índice** na lista de revogação e assina
a VC (SD-JWT) **off-chain**. A VC — que contém os dados pessoais (categoria, validade) —
vai para a wallet do passageiro e **nunca toca a blockchain**.

### Fluxo 3 — Validação no embarque (RF06, RF07, RNF05/06)
O passageiro apresenta a VC (NFC/QR). O validador, **localmente**:
1. recupera o assinante da VC e compara com a **chave pública** da CredDef (em cache);
2. consulta o **status** no `RevocationRegistry` em O(1) (ou no snapshot offline).

Se a assinatura confere **e** o status é `VALID` → **embarque liberado**, em menos de 2 s,
mesmo sem rede.

### Fluxo 4 — Revogação por fraude (RF03)
A operadora chama `revoke(listId, index)` — o bit vira 1 no bitmap. Registra o motivo no
`AuditLog` (sem PII) e publica um novo **snapshot assinado** via `updateSnapshot`. No
próximo *poll*, os validadores baixam o snapshot e passam a **negar** aquela credencial.

### Fluxo 5 — Subsídio e rateio (RF09, RF15)
O GESTOR cria um `SubsidyProgram` com tarifa unitária e pagador (Prefeitura). A cada
embarque elegível, o validador chama `recordValidation` com um **`dailyPassengerHash`**
(hash rotativo diário do passageiro) — o que impede **dupla contagem no mesmo dia** sem
revelar a identidade. No fechamento, o GESTOR chama `settle(programa, operadora, modal)`,
que calcula `quantidade × tarifa`. O evento `Settled` dispara o pagamento real
(PIX/TED) **off-chain**.

### Fluxo 6 — Migração de cartão legado (RF12)
A operadora computa **off-chain** `legacyIdHash = keccak256(sal + numCartão)` e registra
o mapeamento `hash → DID` no `LegacyMappingRegistry`. O número do cartão **nunca** vai em
claro para a cadeia.

---

## 4. Por que isso atende os requisitos não-funcionais

| RNF | Como a PoC atende |
|---|---|
| **RNF02 / RNF12 (LGPD)** | Só hashes, DIDs e status on-chain. PII vive na wallet. Testes confirmam que nenhum claim é enviado a contrato. |
| **RNF04 (segurança)** | `RoleControl` hierárquico + `AccessControl` em toda escrita + `ReentrancyGuard` no `settle` + Solidity 0.8.24 (overflow nativo). |
| **RNF05/06 (latência/embarque)** | Status de revogação é **bitmap O(1)**; a verificação de assinatura é local. |
| **RNF08 (escala)** | A maioria das validações **não gera transação** (só consulta); `recordValidation` só é chamado quando há subsídio; `batchRevoke` para lotes. |
| **RNF09 (offline)** | `updateSnapshot` ancora o hash de um snapshot que o validador usa em cache. |
| **RNF07/13 (disponibilidade/portabilidade)** | Solidity/EVM puro → Besu QBFT, Polygon, Optimism, etc. |

---

## 5. O que você vê ao rodar `npm run demo`

A demonstração imprime, em sequência, cada um dos 6 fluxos com o RF/RNF ao lado.
Os marcos principais:

```
🚍  EMBARQUE LIBERADO  (assinatura válida + credencial VALID) — total < 2s
✓ Dupla contagem barrada                 (anti-fraude do subsídio)
✓ Settled → count=3  amount=1440         (rateio = 3 × tarifa 480)
⛔  EMBARQUE NEGADO (credencial REVOKED)  (após revogação por fraude)
✓ Resolve(legacyHash) → did = did:bora:passageiro:...   (cartão legado migrado)
```

E o resumo final confirma os 6 fluxos OK, com o lembrete do princípio central:
**sem PII on-chain · verificação off-chain · status O(1) · LGPD by design**.

---

## 6. Rastreabilidade rápida (RF/RNF → contrato)

Para a tabela completa, veja `docs/REQUIREMENTS_MAPPING.md`. Resumo dos contratos:

- **RF01/RF11** → `RoleControl`, `IssuerRegistry`
- **RF02/RF13** → `SchemaRegistry`, `CredentialDefinitionRegistry`
- **RF03/RF06/RF07/RF08** → `RevocationRegistry` (+ `AuditLog`)
- **RF04/RF05** → `DidRegistry`
- **RF09/RF15** → `SubsidyManager`
- **RF10/RF14** → eventos em todos os contratos (consumo por subgraph)
- **RF12** → `LegacyMappingRegistry`
