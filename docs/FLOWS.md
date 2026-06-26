# Fluxos — Bora.ID

## Fluxo 1: Onboarding de uma operadora (RF01, RF11)

```
GESTOR (consórcio)                IssuerRegistry         RoleControl          SchemaRegistry      RevocationRegistry      CredDefRegistry
      │                                  │                     │                      │                    │                    │
      │── registerIssuer(did, …) ───────▶│                     │                      │                    │                    │
      │                                  │   IssuerRegistered  │                      │                    │                    │
      │── assignRole(EMISSOR, ctrl) ────────────────────────▶  │                      │                    │                    │
      │                                                                                                                          │
EMISSOR (operadora) toma o controle                                                                                                │
      │── createSchema(...) ───────────────────────────────────────────────────────▶  │                    │                    │
      │── createStatusList(...) ──────────────────────────────────────────────────────────────────────────▶│                    │
      │── createCredentialDefinition(...) ─────────────────────────────────────────────────────────────────────────────────────▶ │
```

## Fluxo 2: Emissão de credencial para passageiro (RF02, RF04, RF05)

```
PASSAGEIRO (App)                  DidRegistry         OPERADORA (off-chain)         RevocationRegistry
      │                                │                      │                              │
      │── createDid(did:bora:...) ───▶ │                      │                              │
      │                                │                      │                              │
      │── solicita credencial (off-chain, com prova de idade/matrícula) ──────────▶ │
      │                                                                              │
      │                                                       │── reserva próximo index na list ──▶│
      │                                                       │                              │
      │◀────────── SD-JWT VC assinado (off-chain) ───────────│                              │
      │                                                                                       │
      │  (VC fica salva apenas na wallet do passageiro — não vai para chain)                  │
```

## Fluxo 3: Validação no embarque (RF06, RF07, RNF05/06)

```
PASSAGEIRO              VALIDADOR (ônibus)              snapshot local         RevocationRegistry
      │                       │                              │                          │
      │── apresenta VC ─────▶ │                              │                          │
      │                       │── verifica assinatura local (chave pública em cache)    │
      │                       │── consulta status no snapshot local ────▶│              │
      │                       │                              │                          │
      │       (se online E snapshot >X min → atualiza)  ────────────────▶│              │
      │                       │◀────── status: VALID ────────│                          │
      │◀── EMBARQUE OK ─────│                              │                          │
      │                       │                                                          │
      │                       │── (assíncrono) recordValidation se elegível ───────────▶│ SubsidyManager
```

Tempo total: <2s mesmo sem rede (RNF06).

## Fluxo 4: Revogação de credencial fraudulenta (RF03)

```
EMISSOR                 RevocationRegistry          AuditLog                Validadores (offline)
   │                          │                        │                          │
   │── revoke(listId, idx) ──▶│                        │                          │
   │                          │── StatusChanged event  │                          │
   │── logEvent(FRAUDE…) ──────────────────────────────▶│                          │
   │── updateSnapshot(...) ──▶│                                                    │
   │                          │                                                    │
   │                                              próximo poll:                    │
   │                                              ──────── baixa snapshot ───────▶│
```

## Fluxo 5: Subsídio + Rateio (RF09, RF15)

```
PREFEITURA (TRUSTEE/GESTOR)        SubsidyManager           OPERADOR(es)        Sistema financeiro (off-chain)
        │                               │                        │                        │
        │── createProgram(...) ─────▶  │                        │                        │
        │                               │                        │                        │
                                                          (todo dia, várias operadoras)
                                                                  │                        │
                                                                  │── recordValidation(programId, …) ──▶│ (acumula por modal)
                                                                  │── …                            ──▶  │
                                                                  │                                     │
        │── settle(programId, op, modal) ─────────────────────────────────────────────────────────────▶ │
        │                               │── Settled(amount) event                              │
        │                                                                              ◀────────│
        │                                                          PIX/TED disparado pelos events
```

## Fluxo 6: Migração de cartão legado (RF12)

```
USUÁRIO (cartão BU)           OPERADORA               LegacyMappingRegistry        DidRegistry
     │                           │                            │                          │
     │── apresenta cartão ─────▶ │                            │                          │
     │                           │── computa hash(sal_op + numCartao) ─────▶              │
     │                           │── createDid(did:bora:..., …) ─────────────────────────▶│
     │                           │── createMapping(hash, did, operatorDid) ───▶│          │
     │                           │                                                        │
     │◀── App Bora.ID instalado com seu DID já populado ────────────────────────│         │
```
