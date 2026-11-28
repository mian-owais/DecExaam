import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";
import "dotenv/config";

/**
 * Networks
 *   hardhat    in-process chain used by `npm test`
 *   localhost  `npm run node` (chain id 31337), for the browser app
 *   fuji       Avalanche Fuji C-Chain testnet (chain id 43113)
 *
 * Secrets come from `.env` (see `.env.example`). Nothing here needs them
 * for compiling or testing.
 */

const FUJI_RPC_URL = process.env.FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc";

/** A 32-byte hex private key, with or without the 0x prefix. Anything else is ignored. */
function deployerAccounts(): string[] {
  const raw = (process.env.DEPLOYER_PRIVATE_KEY || "").trim();
  if (!raw) return [];
  const key = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error("DEPLOYER_PRIVATE_KEY must be a 32-byte hex string (64 hex characters)");
  }
  return [key];
}

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.28",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      // `_score` holds more locals than the legacy pipeline's 16 stack slots.
      viaIR: true,
      // Avalanche C-Chain has run Cancun since the Etna upgrade.
      evmVersion: "cancun",
    },
  },
  networks: {
    hardhat: { chainId: 31337 },
    localhost: { url: "http://127.0.0.1:8545", chainId: 31337 },
    fuji: {
      url: FUJI_RPC_URL,
      chainId: 43113,
      accounts: deployerAccounts(),
    },
  },
  etherscan: {
    // Snowtrace is served by Routescan, which accepts any non-empty key
    // on its free tier. A real key only raises the rate limit.
    apiKey: { fuji: process.env.SNOWTRACE_API_KEY || "verifyContract" },
    customChains: [
      {
        network: "fuji",
        chainId: 43113,
        urls: {
          apiURL: "https://api.routescan.io/v2/network/testnet/evm/43113/etherscan",
          browserURL: "https://testnet.snowtrace.io",
        },
      },
    ],
  },
  sourcify: { enabled: false },
  typechain: { outDir: "typechain-types", target: "ethers-v6" },
  gasReporter: { enabled: process.env.REPORT_GAS === "true" },
  mocha: { timeout: 120_000 },
};

export default config;
