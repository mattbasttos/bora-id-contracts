/*
 * npm start — sobe tudo com um comando:
 *   1) a rede blockchain local (nó Hardhat em http://127.0.0.1:8545), se ainda não estiver rodando
 *   2) o serviço Bora.ID (implanta os contratos se preciso) e a carteira em http://localhost:3000
 *
 * O log do nó vai para logs/rede.log (cada transação aparece lá).
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const RPC_URL = process.env.RPC_URL || "http://127.0.0.1:8545";

async function rpcUp() {
  try {
    const r = await fetch(RPC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

async function main() {
  let node = null;
  if (await rpcUp()) {
    console.log(`Rede já está rodando em ${RPC_URL} — usando a existente.`);
  } else {
    fs.mkdirSync(path.join(ROOT, "logs"), { recursive: true });
    const logFile = path.join(ROOT, "logs", "rede.log");
    const out = fs.openSync(logFile, "w");
    const cli = require.resolve("hardhat/internal/cli/cli.js", { paths: [ROOT] });
    const { port, hostname } = new URL(RPC_URL);
    node = spawn(process.execPath, [cli, "node", "--hostname", hostname, "--port", port || "8545"], {
      cwd: ROOT,
      stdio: ["ignore", out, out],
    });
    console.log(`Subindo a rede local (log em logs/rede.log)…`);
    for (let i = 0; i < 90 && !(await rpcUp()); i++) await new Promise((r) => setTimeout(r, 1000));
    if (!(await rpcUp())) {
      console.error("A rede não respondeu. Veja logs/rede.log.");
      process.exit(1);
    }
    console.log(`Rede no ar em ${RPC_URL}.`);
  }

  process.env.RPC_URL = RPC_URL;
  require("./server.js");

  const stop = () => {
    if (node) node.kill();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main();
