/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * The Solana JSON-RPC endpoint the whole app talks to. Devnet's free
   * public endpoint when unset. See src/rpcConfig.ts.
   */
  readonly VITE_SOLANA_RPC_URL?: string;
  /** "finalized" (default) or "confirmed". Only set this on a cluster where Alpenglow is not yet active. See rpcConfig.ts. */
  readonly VITE_SOLANA_COMMITMENT?: string;
  /** A second RPC endpoint, used only when VITE_SOLANA_RPC_URL rate-limits or errors. Set to `/api/rpc` to keep the provider key server-side. See rpcFailover.ts. */
  readonly VITE_SOLANA_FALLBACK_RPC_URL?: string;
  /** Optional pub/sub WebSocket endpoint; derived from the RPC URL when unset. */
  readonly VITE_SOLANA_WS_URL?: string;
  /** Optional explicit cluster, for a provider URL whose hostname doesn't name one. */
  readonly VITE_SOLANA_CLUSTER?: "mainnet-beta" | "mainnet" | "devnet" | "testnet" | "localnet";

  /** @deprecated Previous name for VITE_SOLANA_RPC_URL; still read so existing deployments keep working. */
  readonly VITE_RPC_ENDPOINT?: string;
  /** @deprecated Previous name for VITE_SOLANA_WS_URL. */
  readonly VITE_WS_ENDPOINT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** Injected by vite.config.ts -- a short per-build id, shown in the sidebar so a stale cached build is visible rather than guessed at. */
declare const __BUILD_ID__: string;
