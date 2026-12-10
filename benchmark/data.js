// Gerado por scripts/benchmark.js — não editar à mão.
window.BORA_BENCH = {
  "generatedAt": "2026-06-26T20:01:49.889Z",
  "network": "hardhat",
  "params": {
    "N_VAL": 200,
    "N_RES": 100,
    "BATCHES": [
      1,
      10,
      100,
      500
    ],
    "N_READS": 2000,
    "BLOCK_GAS": 16000000,
    "BLOCK_TIME": 2
  },
  "gasPorOperacao": [
    {
      "operacao": "RoleControl.assignRole",
      "gas": 51209,
      "txPorBloco": 312,
      "txPorMin": 9360
    },
    {
      "operacao": "IssuerRegistry.registerIssuer",
      "gas": 170282,
      "txPorBloco": 93,
      "txPorMin": 2790
    },
    {
      "operacao": "DidRegistry.createDid",
      "gas": 115847,
      "txPorBloco": 138,
      "txPorMin": 4140
    },
    {
      "operacao": "SchemaRegistry.createSchema",
      "gas": 193579,
      "txPorBloco": 82,
      "txPorMin": 2460
    },
    {
      "operacao": "RevocationRegistry.createStatusList",
      "gas": 105605,
      "txPorBloco": 151,
      "txPorMin": 4530
    },
    {
      "operacao": "CredDef.createCredentialDefinition",
      "gas": 180746,
      "txPorBloco": 88,
      "txPorMin": 2640
    },
    {
      "operacao": "RevocationRegistry.reserveIndex",
      "gas": 55665,
      "txPorBloco": 287,
      "txPorMin": 8610
    },
    {
      "operacao": "RevocationRegistry.revoke",
      "gas": 58534,
      "txPorBloco": 273,
      "txPorMin": 8190
    },
    {
      "operacao": "RevocationRegistry.suspend",
      "gas": 58453,
      "txPorBloco": 273,
      "txPorMin": 8190
    },
    {
      "operacao": "RevocationRegistry.updateSnapshot",
      "gas": 81374,
      "txPorBloco": 196,
      "txPorMin": 5880
    },
    {
      "operacao": "SubsidyManager.createProgram",
      "gas": 143843,
      "txPorBloco": 111,
      "txPorMin": 3330
    },
    {
      "operacao": "SubsidyManager.recordValidation",
      "gas": 78429,
      "txPorBloco": 204,
      "txPorMin": 6120
    },
    {
      "operacao": "SubsidyManager.settle",
      "gas": 62916,
      "txPorBloco": 254,
      "txPorMin": 7620
    },
    {
      "operacao": "AuditLog.logEvent",
      "gas": 37984,
      "txPorBloco": 421,
      "txPorMin": 12630
    },
    {
      "operacao": "LegacyMapping.createMapping",
      "gas": 122450,
      "txPorBloco": 130,
      "txPorMin": 3900
    }
  ],
  "vazaoLocal": {
    "reserveIndexTxPorS": 733,
    "recordValidationTxPorS": 564
  },
  "batchRevoke": [
    {
      "lote": 1,
      "gasTotal": 60336,
      "gasPorItem": 60336
    },
    {
      "lote": 10,
      "gasTotal": 82890,
      "gasPorItem": 8289
    },
    {
      "lote": 100,
      "gasTotal": 479452,
      "gasPorItem": 4795
    },
    {
      "lote": 500,
      "gasTotal": 2290120,
      "gasPorItem": 4580
    }
  ],
  "leitura": {
    "nReads": 2000,
    "msPorLeitura": 0.5364
  },
  "rnf08": {
    "gasRecordValidation": 78429,
    "validacoesPorMinProjetadas": 6120,
    "atende": true
  }
};
