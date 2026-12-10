# Customização dos testes operacionais

Todo o cenário operacional (operadoras, programas, subsídios, modais e volumes) é
declarado em **`scripts/scenario.config.js`**. Na maioria dos casos você edita só
esse arquivo e roda `npm run dashboard` de novo — sem tocar em lógica.

A exceção é **adicionar um novo meio de transporte**, que exige uma pequena mudança
nos contratos (explicada no fim).

---

## 1. Mudar nomes e valores

Abra `scripts/scenario.config.js`.

- **Tarifa de referência**: `tarifaCheia` (em centavos). `440` = R$ 4,40.
- **Nome/CNPJ de uma operadora**: campos `nome` e `cnpj` em `operadoras`.
- **Nome de um programa**: campo `nome` em `programas`.
- **Volumes** (quantas credenciais, validações, etc.): seção `volumes`.

Depois é só:

```bash
npm run dashboard      # regenera dashboard/data.js + relatório no terminal
```

---

## 2. Adicionar um novo programa de subsídio

Em `programas`, acrescente um objeto. `tipo` é `"GRATUIDADE"` (repassa a tarifa
cheia) ou `"MEIA_PASSAGEM"` (repassa metade). O `repasse` é opcional — se omitido,
é derivado da `tarifaCheia`.

```js
programas: [
  { nome: "Gratuidade Idoso 2026", tipo: "GRATUIDADE" },
  { nome: "Meia-Passagem Estudantil 2026", tipo: "MEIA_PASSAGEM" },
  // novo:
  { nome: "Gratuidade PCD 2026", tipo: "GRATUIDADE" },               // repasse derivado (440)
  { nome: "Tarifa Social 2026", tipo: "MEIA_PASSAGEM", repasse: 150 }, // repasse explícito (R$ 1,50)
],
```

Para que o novo programa apareça com valores no painel, registre validações e
liquidações dele na seção `volumes`:

```js
validacoes: [
  // ...
  { programa: "Gratuidade PCD 2026", operadora: "did:bora:operadora:consorcio-belem", modal: "BUS", quantidade: 20 },
],
liquidar: [
  // ...
  { programa: "Gratuidade PCD 2026", operadora: "did:bora:operadora:consorcio-belem", modal: "BUS" },
],
```

> Observação: o contrato `SubsidyManager` só conhece dois **tipos** de benefício
> (`GRATUIDADE`, `MEIA_PASSAGEM`). Você pode criar **quantos programas quiser** de
> cada tipo — "PCD", "Tarifa Social", "Estudante", etc. — sem mexer no contrato.
> Só é preciso alterar o contrato se você quiser um *tipo* novo além desses dois.

---

## 3. Adicionar uma nova operadora

Em `operadoras`, acrescente um objeto. `signerIndex` é o índice da conta Hardhat
que controla a operadora — use um índice livre (5 a 17 estão livres; 0,1,18,19 são
reservados para trustee, gestor, validador e prefeitura).

```js
operadoras: [
  // ...
  {
    did: "did:bora:operadora:ananindeua",
    nome: "Viação Ananindeua",
    cnpj: "11.222.333/0001-44",
    modais: ["BUS", "BRT"],
    signerIndex: 5,
  },
],
```

E adicione o volume de credenciais dela:

```js
credenciaisPorOperadora: {
  // ...
  "did:bora:operadora:ananindeua": 30,
},
```

---

## 4. Adicionar um novo meio de transporte

Os modais já suportados são `BUS`, `BRT`, `FERRY`, `VLT`, `TRAIN`. Se o modal que
você quer **já está nessa lista** (ex.: usar `VLT` ou `TRAIN`), basta referenciá-lo
na config — nada de contrato. Por exemplo:

```js
{ did: "did:bora:operadora:vlt-belem", nome: "VLT de Belém", cnpj: "...", modais: ["VLT"], signerIndex: 6 },
// e em validacoes / liquidar use modal: "VLT"
```

Se o modal **não existe ainda** (ex.: `MONOTRILHO`, `BICICLETA`), são 3 edições:

**(a)** `contracts/subsidies/SubsidyManager.sol` — adicione o item **ao final** do enum
(nunca reordene os existentes, pois os índices ficam gravados nos eventos já emitidos):

```solidity
enum TransportMode {
    BUS, BRT, FERRY, VLT, TRAIN,
    MONOTRILHO   // novo (índice 5)
}
```

**(b)** `contracts/issuers/IssuerRegistry.sol` — adicione o bit correspondente:

```solidity
uint256 public constant MODE_MONOTRILHO = 1 << 5;
```

**(c)** `scripts/indexer.js` — adicione o modal aos dois mapas no topo do arquivo:

```js
const MODE_INDEX = { BUS: 0, BRT: 1, FERRY: 2, VLT: 3, TRAIN: 4, MONOTRILHO: 5 };
const MODE_LABEL = ["Ônibus", "BRT", "Barca", "VLT", "Trem", "Monotrilho"];
```

Depois recompile e regenere:

```bash
npm run compile
npm run dashboard
```

> Faça o mesmo nos mapas `MODE`/`MODE_BUS...` de `scripts/benchmark.js` e dos testes
> apenas se for usar o novo modal lá.

---

## 5. Resumo: o que muda onde

| Quero… | Edito | Precisa recompilar? |
|---|---|---|
| Trocar nome/CNPJ/valor | `scenario.config.js` | Não |
| Novo programa (gratuidade/meia) | `scenario.config.js` | Não |
| Nova operadora | `scenario.config.js` | Não |
| Usar modal já existente (VLT/Trem) | `scenario.config.js` | Não |
| **Novo modal inédito** | `SubsidyManager.sol` + `IssuerRegistry.sol` + `indexer.js` | **Sim** |
| **Novo tipo de benefício** (além de gratuidade/meia) | `SubsidyManager.sol` (enum `SubsidyKind`) | **Sim** |

Sempre que terminar, rode `npm test` para garantir que nada quebrou e
`npm run dashboard` para atualizar o painel.
