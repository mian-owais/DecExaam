/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Which chain this build talks to: "localhost" (a local Hardhat node,
   * the default) or "fuji" (Avalanche Fuji, chain id 43113). The contract
   * address is not configured here; it comes from the deployments file the
   * deploy script writes. See src/evm/config.ts.
   */
  readonly VITE_EVM_NETWORK?: "localhost" | "fuji";
  /**
   * Overrides the network's public JSON-RPC endpoint, e.g. with a
   * provider URL. Inlined into the public bundle like every `VITE_`
   * variable, so it must not carry a secret key.
   */
  readonly VITE_EVM_RPC_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** An injected EIP-1193 wallet (MetaMask, Core, ...), if the browser has one. */
interface Window {
  ethereum?: import("ethers").Eip1193Provider & {
    on?(event: string, listener: (...args: never[]) => void): void;
    removeListener?(event: string, listener: (...args: never[]) => void): void;
  };
}
