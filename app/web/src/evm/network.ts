/**
 * The EVM chains the app can talk to, and the deployment on each.
 *
 * Node-safe on purpose (no `import.meta.env`), for the same reason
 * studentWallet.ts is: scripts and tests run under plain Node and must
 * agree with the browser about addresses. `config.ts` is the thin layer
 * that reads the Vite environment.
 */

import deploymentsJson from "./generated/deployments.json";

export type EvmNetworkName = "localhost" | "fuji";

export type EvmNetwork = {
  name: EvmNetworkName;
  label: string;
  chainId: number;
  /** Public RPC. A build can override it (VITE_EVM_RPC_URL) with a provider URL. */
  rpcUrl: string;
  /** Block explorer base URL, or null where there is none (a local node). */
  explorerUrl: string | null;
  currency: { name: string; symbol: string; decimals: 18 };
  /**
   * Largest block span one `eth_getLogs` call may cover. Fuji's public
   * RPC refuses more than 100 (measured on Fuji's public endpoint); a local node has no limit worth naming.
   */
  maxLogRange: number;
};

export const NETWORKS: Record<EvmNetworkName, EvmNetwork> = {
  localhost: {
    name: "localhost",
    label: "Local Hardhat node",
    chainId: 31337,
    rpcUrl: "http://127.0.0.1:8545",
    explorerUrl: null,
    currency: { name: "Avalanche", symbol: "AVAX", decimals: 18 },
    maxLogRange: 100_000,
  },
  fuji: {
    name: "fuji",
    label: "Avalanche Fuji Testnet",
    chainId: 43113,
    rpcUrl: "https://api.avax-test.network/ext/bc/C/rpc",
    explorerUrl: "https://testnet.snowtrace.io",
    currency: { name: "Avalanche", symbol: "AVAX", decimals: 18 },
    maxLogRange: 100,
  },
};

export type Deployment = {
  network: string;
  address: string;
  /** Block the contract was created in: the floor for every event query. */
  deployBlock: number;
  maxStudentFundWei: string;
  deployedAt: string;
};

/** Written by `evm/scripts/deploy.ts`, keyed by chain id. */
export const DEPLOYMENTS = deploymentsJson as Record<string, Deployment>;

export function isEvmNetworkName(value: unknown): value is EvmNetworkName {
  return value === "localhost" || value === "fuji";
}

export function deploymentFor(network: EvmNetwork): Deployment | null {
  return DEPLOYMENTS[String(network.chainId)] ?? null;
}

/** As `deploymentFor`, but with the instruction a developer needs when there is none. */
export function requireDeployment(network: EvmNetwork): Deployment {
  const deployment = deploymentFor(network);
  if (!deployment) {
    const script = network.name === "fuji" ? "deploy:fuji" : "deploy:local";
    throw new Error(
      `DecExam is not deployed on ${network.label} (chain ${network.chainId}). ` +
        `Run \`npm run ${script}\` in evm/ to deploy it and record the address.`
    );
  }
  return deployment;
}

export function explorerTxUrl(network: EvmNetwork, txHash: string): string | null {
  return network.explorerUrl ? `${network.explorerUrl}/tx/${txHash}` : null;
}

export function explorerAddressUrl(network: EvmNetwork, address: string): string | null {
  return network.explorerUrl ? `${network.explorerUrl}/address/${address}` : null;
}

/**
 * The parameters `wallet_addEthereumChain` takes, so a browser wallet can
 * be switched to (or taught about) the app's chain in one click.
 */
export function walletChainParams(network: EvmNetwork) {
  return {
    chainId: `0x${network.chainId.toString(16)}`,
    chainName: network.label,
    nativeCurrency: network.currency,
    rpcUrls: [network.rpcUrl],
    blockExplorerUrls: network.explorerUrl ? [network.explorerUrl] : [],
  };
}
