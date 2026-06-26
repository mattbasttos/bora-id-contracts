require("@nomicfoundation/hardhat-toolbox");

/**
 * Configuração Hardhat — Bora.ID Smart Contracts
 *
 * - Solidity 0.8.24 (paridade com indy-besu; checks aritméticos nativos — RNF04)
 * - Rede `hardhat` (in-memory) para testes e demo locais
 * - Rede `besu` para deploy em Hyperledger Besu QBFT (RNF07/RNF13)
 *
 * As credenciais da rede Besu vêm de variáveis de ambiente (.env) para não
 * versionar chaves privadas. Veja .env.example.
 */
try {
  require("dotenv").config();
} catch (_) {
  /* .env opcional — sem dotenv usamos defaults */
}

const BESU_RPC_URL = process.env.BESU_RPC_URL || "http://127.0.0.1:8545";
const DEPLOYER_PRIVATE_KEY = process.env.DEPLOYER_PRIVATE_KEY || "";

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "paris", // compatível com Besu QBFT
    },
  },
  networks: {
    hardhat: {
      // rede efêmera usada por `npm test` e `npm run demo`
      chainId: 1337,
    },
    besu: {
      url: BESU_RPC_URL,
      chainId: Number(process.env.BESU_CHAIN_ID || 1337),
      accounts: DEPLOYER_PRIVATE_KEY ? [DEPLOYER_PRIVATE_KEY] : [],
      gasPrice: 0, // redes Besu permissionadas tipicamente usam gas grátis
    },
  },
  mocha: {
    timeout: 120000,
  },
  gasReporter: {
    // Ative com:  REPORT_GAS=true npm test
    enabled: process.env.REPORT_GAS === "true",
    currency: "BRL",
    showMethodSig: true,
    excludeContracts: [],
    // Sem API key não busca preço — mostra só unidades de gas (offline).
  },
};
