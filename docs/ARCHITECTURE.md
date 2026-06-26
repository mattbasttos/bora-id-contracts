# Arquitetura — Bora.ID Smart Contracts

## 1. Princípios

1. **Sem PII on-chain.** A blockchain só armazena identificadores, hashes e estados (ativo/revogado). Nenhum CPF, RG, nome, foto, biometria ou matrícula é gravada na cadeia.
2. **Verificação rápida e offline.** O bitmap de revogação (StatusList2021) permite verificar status com uma única operação O(1) em snapshot local — atende RNF05 (<200ms), RNF06 (<2s embarque) e RNF09 (resiliência offline).
3. **Modular e plugável.** Cada contrato é independente; novos modais (RF13) são acomodados via `transportModes` (bitmask) e novos esquemas via `SchemaRegistry`.
4. **Hierarquia de papéis.** TRUSTEE (rede) → GESTOR (consórcio) → OPERADOR/EMISSOR (operadora). Compatível com governança pública (RF11).

## 2. Mapa de componentes (versão simplificada)

```
┌─────────────────────────────── on-chain (Besu/EVM) ──────────────────────────────┐
│                                                                                  │
│  RoleControl ──┬──> AccessControl <──┬── IssuerRegistry                          │
│                │                     │        │                                  │
│                │                     │        ├──> SchemaRegistry                │
│                │                     │        │        │                         │
│                │                     │        │        └──> CredentialDefinition │
│                │                     │        │                                  │
│                │                     │        └──> RevocationRegistry            │
│                │                     │                                           │
│                │                     ├── SubsidyManager                          │
│                │                     ├── AuditLog                                │
│                │                     └── LegacyMappingRegistry                   │
│                │                                                                 │
│  DidRegistry  (independente — qualquer wallet pode criar seu DID)                │
└──────────────────────────────────────────────────────────────────────────────────┘
        ▲                                ▲
        │                                │
   off-chain wallet              off-chain validador
   (App do Passageiro)           (ônibus/terminal)
```

## 3. Fluxos principais

### 3.1 Onboarding de operadora (RF01)
1. **GESTOR** chama `IssuerRegistry.registerIssuer(...)` com DID, CNPJ, modais.
2. **GESTOR** chama `RoleControl.assignRole(EMISSOR, controller)`.
3. Operadora chama `SchemaRegistry.createSchema(...)` para cada tipo de credencial (estudante, idoso, etc.).
4. Operadora chama `RevocationRegistry.createStatusList(...)` (capacity = ex.: 1.000.000).
5. Operadora chama `CredentialDefinitionRegistry.createCredentialDefinition(...)` ligando esquema + lista de revogação + chave pública.

### 3.2 Emissão de credencial para passageiro (RF02 + RF04)
1. Passageiro cria `did:bora:...` via `DidRegistry.createDid` no app (autossoberania — RF05).
2. Passageiro solicita credencial à operadora (off-chain).
3. Operadora valida dados (CPF/RG verificados off-chain), aloca o próximo `revocationIndex` na sua `StatusList`, assina a VC com a chave da CredDef.
4. VC assinada (com PII) vai para a wallet do passageiro. **Nada disso toca a chain.**

### 3.3 Validação no embarque (RF06 + RF07)
1. Passageiro apresenta VC via NFC/QR ao validador.
2. Validador verifica off-chain (assinatura via chave pública da CredDef on-chain — pode estar em cache).
3. Validador consulta `RevocationRegistry.getStatus(listId, index)` — em modo offline, usa o snapshot já baixado e verificado pelo hash.
4. Se VALID → embarque liberado. Total: <2s mesmo offline.

### 3.4 Revogação (RF03)
1. Operadora detecta fraude/expiração e chama `RevocationRegistry.revoke(listId, index)`.
2. Periodicamente, operadora gera snapshot assinado e chama `updateSnapshot(...)`.
3. Validadores baixam snapshots a cada N minutos quando online.

### 3.5 Subsídio e rateio (RF09 + RF15)
1. Prefeitura/governo, via **GESTOR**, cria um `SubsidyProgram` com tarifa unitária.
2. Validador, ao identificar credencial elegível, chama `SubsidyManager.recordValidation(programId, operatorDid, mode, dailyPassengerHash)`.
3. O `dailyPassengerHash` rotaciona a cada 00:00 (gerado pelo validador a partir do DID + sal do dia) — evita correlação e dupla contagem.
4. No fechamento mensal, **GESTOR** chama `settle(programId, operatorDid, mode)` por operadora/modal.
5. Eventos `Settled` alimentam dashboards (RF14).

## 4. Decisões de design

| Decisão | Justificativa |
|---|---|
| **StatusList2021 em bitmap on-chain** | Suporta milhões de credenciais sem explodir storage; verificação O(1); compatível com a spec W3C. |
| **DID Document apenas como hash** | RNF02 — nem mesmo a chave pública é exposta on-chain; resolução completa via URI (IPFS/HTTPS). |
| **Sem token nativo** | A validação de embarque deve ser instantânea e gratuita; pagamentos reais ocorrem off-chain (TED/PIX) com base nos eventos `Settled`. |
| **Daily hash rotativo** | Permite anti-double-spending diário sem persistir identidade do passageiro. |
| **Hierarquia 4 papéis** | Combina governança pública (TRUSTEE) com autonomia das operadoras (GESTOR/EMISSOR/OPERADOR). |
| **CNPJ on-chain** | Diferentemente de CPF, CNPJ é informação **pública** por definição legal (Receita Federal); pode ser exposta. |

## 5. Escolha de stack

- **Solidity 0.8.24** — paridade com indy-besu mais recente.
- **Hyperledger Besu (QBFT)** — atende RNF07 (>99% disponibilidade) e RNF13 (portabilidade EVM).
- **OpenZeppelin** — base testada para AccessControl/upgrades, embora aqui usemos um RoleControl customizado mais aderente ao domínio Indy.
