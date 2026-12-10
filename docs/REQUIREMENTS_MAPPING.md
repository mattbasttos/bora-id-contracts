# Rastreabilidade — Requisitos × Contratos

Este documento mapeia cada Requisito Funcional (RF) e Não-Funcional (RNF) do projeto Bora.ID
ao(s) contrato(s) que o atende(m), incluindo a função/evento específico.

## Requisitos Funcionais

### RF01 — Cadastro e gestão de emissores
- **Contrato**: `IssuerRegistry`
- **Funções**: `registerIssuer`, `updateMetadata`, `setStatus`, `changeController`
- **Eventos**: `IssuerRegistered`, `IssuerStatusChanged`
- **Papéis**: chamadas restritas a `GESTOR`/`TRUSTEE`

### RF02 — Emissão de credenciais verificáveis
- **Contratos**: `SchemaRegistry`, `CredentialDefinitionRegistry`
- **Funções**: `createSchema`, `createCredentialDefinition`
- **Padrões**: W3C VC Data Model 2.0, AnonCreds, SD-JWT
- **Observação**: a credencial em si fica off-chain (na wallet do passageiro). On-chain só fica a "definição" (chave pública, esquema, lista de revogação)

### RF03 — Revogação e auditoria de credenciais
- **Contratos**: `RevocationRegistry` + `AuditLog`
- **Funções**: `revoke`, `suspend`, `unsuspend`, `batchRevoke`
- **Eventos**: `StatusChanged`, `AuditEvent`

### RF04 — Wallet do passageiro
- **Contrato**: `DidRegistry` (apenas como âncora)
- **Funções**: `createDid`, `updateDid`, `deactivateDid`
- **Observação**: a wallet em si é o app móvel; on-chain só registramos o DID

### RF05 — Controle do usuário sobre seus dados
- **Contrato**: `DidRegistry`
- **Garantia**: somente o `controller` pode alterar/desativar um DID; a desativação garante o "direito ao esquecimento" (LGPD)

### RF06 — Validação no embarque
- **Off-chain** (validador) + consulta a `RevocationRegistry.getStatus` ou snapshot offline
- **Latência**: <200ms (RNF05) — bitmap O(1)

### RF07 — Operação online e offline
- **Contrato**: `RevocationRegistry.updateSnapshot` + `getBitmapSlot`
- **Mecanismo**: snapshot assinado pelo emissor, hash âncorado on-chain; validador opera com cache se rede cair

### RF08 — Consulta de status da credencial
- **Contrato**: `RevocationRegistry`
- **Função**: `getStatus(listId, index) → VALID|REVOKED|SUSPENDED`

### RF09 — Controle de gratuidades e subsídios
- **Contrato**: `SubsidyManager`
- **Funções**: `createProgram`, `recordValidation`, `settle`
- **Anti-fraude**: `dailyPassengerHash` impede dupla contagem no mesmo dia

### RF10 — Monitoramento operacional e indicadores
- **Mecanismo**: eventos em todos os contratos consumidos por subgraph (The Graph) ou indexer customizado

### RF11 — Integração com políticas públicas digitais
- **Contratos**: `RoleControl` (papel `TRUSTEE` para órgãos públicos) + `IssuerRegistry`
- **Cenário**: Secretaria de Educação como emissor da credencial estudante; Prefeitura como pagador no `SubsidyManager`

### RF12 — Integração com sistemas legados
- **Contrato**: `LegacyMappingRegistry`
- **Função**: `createMapping(legacyIdHash, did, operatorDid)`
- **Privacidade**: hash salgado, nunca o número do cartão em texto puro

### RF13 — Suporte multimodal e expansão
- **Mecanismos**:
  - `IssuerRegistry.transportModes` (bitmask: ônibus, metrô, BRT, VLT, trem, barca…)
  - `SubsidyManager.TransportMode` enum
  - `SchemaRegistry` permite novos esquemas a qualquer momento

### RF14 — Relatórios e dashboards
- **Mecanismo**: eventos consumidos por backend off-chain (C4. Monitoramento na arquitetura Bora.ID)
- **Eventos críticos**: `ValidationRecorded`, `Settled`, `StatusChanged`, `AuditEvent`

### RF15 — Rateio inteligente de custos
- **Contrato**: `SubsidyManager`
- **Modelo**: contadores por (programa × operadora × modal) → `settle()` gera o rateio do período

## Requisitos Não Funcionais

### RNF01 — Interoperabilidade com padrões abertos
- W3C DID Core (método `did:bora`)
- W3C Verifiable Credentials Data Model 2.0
- W3C StatusList2021 (modelo do `RevocationRegistry`)
- EIP-712 (assinaturas estruturadas)

### RNF02 — Privacidade sem dados pessoais na blockchain
- `DidRegistry` armazena apenas hash do documento, não o documento
- `LegacyMappingRegistry` só persiste hash salgado
- `SubsidyManager` usa `dailyPassengerHash` rotativo
- VCs com PII ficam **exclusivamente off-chain** na wallet

### RNF03 — Privacy by Design
- Selective disclosure via SD-JWT (off-chain)
- Pseudonimização rotativa
- Direito ao esquecimento via `DidRegistry.deactivateDid`

### RNF04 — Segurança, autenticidade e integridade
- `RoleControl` com hierarquia validada
- `AccessControl` modificadores em todas as escritas
- Hashes para integridade (`metadataHash`, `documentHash`, `snapshotHash`)
- Solidity 0.8.24 com checks aritméticos nativos

### RNF05 — Latência de verificação <200ms
- Bitmap O(1) na `RevocationRegistry`
- Verificação criptográfica off-chain (não toca chain a cada embarque)

### RNF06 — Tempo médio de embarque <2s
- Snapshot pré-baixado pelo validador
- Verificação completamente local quando offline

### RNF07 — Disponibilidade >99%
- Hyperledger Besu QBFT com múltiplos validators (rede permissionada)
- Contratos não têm pontos únicos de falha

### RNF08 — Escalabilidade 1.000 validações/min
- A maioria das validações **não** gera transação (só consulta)
- `recordValidation` é chamado apenas quando há subsídio elegível
- `batchRevoke` para operações em lote

### RNF09 — Resiliência com conectividade limitada
- `RevocationRegistry.updateSnapshot` + `snapshotHash` permitem cache offline confiável

### RNF10 — Usabilidade e acessibilidade
- Implementado no app mobile (não nos contratos)
- Contratos expõem APIs simples para o app

### RNF11 — Auditabilidade
- Todo contrato emite eventos `indexed`
- `AuditLog` provê canal genérico para eventos administrativos

### RNF12 — Conformidade regulatória e LGPD
- Sem PII on-chain (RNF02 reforça)
- `DidRegistry.deactivateDid` para direito ao esquecimento
- Eventos podem ser anonimizados a posteriori (já são, na verdade — não contêm PII)

### RNF13 — Portabilidade tecnológica
- Solidity → roda em Besu, Polygon, Optimism, qualquer EVM
- Sem dependência de extensões proprietárias

### RNF14 — Sustentabilidade e evolução
- Modular: novos contratos sem afetar existentes
- Padrão de upgrade via `UpgradeControl` pode ser adicionado se necessário (similar ao indy-besu)
