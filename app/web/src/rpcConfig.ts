/**
 * The one place the app decides which Solana cluster it talks to.
 *
 * Everything is environment-driven, so moving between a local validator,
 * devnet and a paid mainnet provider is a change to `VITE_SOLANA_RPC_URL`
 * and nothing else -- no source edit, no rebuild of any module but this
 * one. No provider is named anywhere in the source: a Helius, Triton or
 * QuickNode URL is just a value this file reads.
 *
 * Defaults to the free public devnet endpoint, which is the intended
 * setting for day-to-day development and for the dev deployment. A paid
 * provider costs credits per call and buys nothing while developing, so
 * it has to be opted into explicitly rather than inherited by accident.
 *
 * SECURITY: a provider URL routinely carries its API key in the query
 * string (`?api-key=...`). Nothing here may log, render or embed the raw
 * URL -- `redactRpcUrl` exists for the cases that need to show it, and
 * cluster inference deliberately reads the hostname only, never the
 * query.
 */

import type { Finality } from "@solana/web3.js";

export type SolanaCluster = "mainnet-beta" | "devnet" | "testnet" | "localnet";

/**
 * Solana's own free devnet endpoint. Also used on its own for airdrops
 * (see `airdrop` in solana.ts) regardless of which provider is configured.
 */
export const PUBLIC_DEVNET_RPC_URL = "https://api.devnet.solana.com";

/** Trims and discards empty/whitespace values -- an env var set to "" must not beat the next fallback. */
function firstConfigured(...values: (string | undefined)[]): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

/**
 * The JSON-RPC endpoint every connection in the app is built from.
 *
 * `VITE_RPC_ENDPOINT` is the previous name for this variable, still read
 * so an existing deployment that has not been updated yet keeps working
 * rather than silently falling back to a different cluster than its
 * operator configured. Setting `VITE_SOLANA_RPC_URL` supersedes it
 * completely, including its `VITE_WS_ENDPOINT` companion -- see
 * `usingLegacyVars`. Prefer `VITE_SOLANA_RPC_URL` everywhere new.
 */
const configuredRpcUrl = firstConfigured(import.meta.env.VITE_SOLANA_RPC_URL);
const legacyRpcUrl = firstConfigured(import.meta.env.VITE_RPC_ENDPOINT);

export const RPC_URL = configuredRpcUrl ?? legacyRpcUrl ?? PUBLIC_DEVNET_RPC_URL;

/**
 * A second JSON-RPC endpoint, reached for only when `RPC_URL` refuses to
 * serve -- see rpcFailover.ts for the policy and why it matters.
 *
 * The intended arrangement is free public devnet as `VITE_SOLANA_RPC_URL`
 * and a paid provider here: normal traffic costs nothing, and credits are
 * spent only in the minutes the free endpoint is rate-limiting, which is
 * when an exam is in progress and a stalled page is a real failure.
 *
 * Ignored when it equals the primary -- that configuration would double
 * every failed call against the same endpoint that just refused it.
 *
 * SECURITY: this is a `VITE_` variable, so whatever it holds is inlined
 * into the public bundle. **Set it to `/api/rpc`**, this app's own relay
 * (api/rpc.ts), which holds the provider URL and its key in the server-only
 * `SOLANA_FALLBACK_RPC_URL`. Putting a provider URL here directly also
 * works, and is what the failover was built against first, but it publishes
 * the key to anyone who reads the bundle -- and the provider's own "allowed
 * domains" rule was measured not to enforce, so nothing else was stopping
 * it being used.
 */
const configuredFallbackRpcUrl = firstConfigured(import.meta.env.VITE_SOLANA_FALLBACK_RPC_URL);

export const FALLBACK_RPC_URL =
  configuredFallbackRpcUrl && configuredFallbackRpcUrl !== RPC_URL ? configuredFallbackRpcUrl : undefined;

/**
 * Whether the legacy variable pair is the one actually in force.
 *
 * The two legacy names are honoured together or not at all. Mixing them
 * is worse than ignoring them: an environment that still has the old
 * `VITE_WS_ENDPOINT` from a paid provider, and gains a new
 * `VITE_SOLANA_RPC_URL` pointing somewhere free, would otherwise send its
 * JSON-RPC one way and hold an open subscription to the other -- billing
 * for a provider the operator believes they have stopped using.
 */
const usingLegacyVars = configuredRpcUrl === undefined && legacyRpcUrl !== undefined;

/**
 * The pub/sub WebSocket endpoint, or undefined to let web3.js derive it.
 *
 * Deriving is right for essentially every provider: web3.js swaps the
 * scheme to ws(s) and, only when the URL names an explicit port, shifts
 * that port by one -- which is exactly the convention a local validator
 * (8899 -> 8900) uses, and exactly what a hosted provider on 443 needs
 * left alone. The previous code defaulted this to `ws://127.0.0.1:8900`,
 * so any deployment that set an RPC URL but forgot the matching WS one
 * pointed its subscriptions at the viewer's own machine and every
 * `confirmTransaction` sat until it timed out.
 */
export const WS_URL = firstConfigured(
  import.meta.env.VITE_SOLANA_WS_URL,
  usingLegacyVars ? import.meta.env.VITE_WS_ENDPOINT : undefined
);

/**
 * The commitment every connection, provider and confirmation in the app
 * uses.
 *
 * `finalized`, not `confirmed`, since Alpenglow. Under the old TowerBFT
 * consensus `finalized` lagged `confirmed` by ~32 slots (~12.8s), so an app
 * that wanted responsiveness had to accept the weaker guarantee. Alpenglow
 * collapses the two -- measured on devnet, `getSlot` at either commitment
 * returns the identical slot -- so the stronger guarantee is now free, and
 * for an exam system a saved answer being *final* rather than merely
 * confirmed is worth having on its own merits. Anza has also said
 * `confirmed` will be deprecated and removed in a later release.
 *
 * `Finality` rather than `Commitment` deliberately: it admits only
 * `confirmed` and `finalized`, which is what `getTransaction` accepts, and
 * it rules out `processed` -- a level this app should never use, since a
 * processed-but-dropped answer would look saved and not be.
 *
 * Override with `VITE_SOLANA_COMMITMENT` when pointing at a cluster where
 * Alpenglow is NOT yet active: there `finalized` still costs ~12.8s, which
 * would put that delay in front of every answer a candidate saves.
 */
const configuredCommitment = firstConfigured(import.meta.env.VITE_SOLANA_COMMITMENT);

export const COMMITMENT: Finality =
  configuredCommitment === "confirmed" || configuredCommitment === "finalized" ? configuredCommitment : "finalized";

function normaliseCluster(value: string | undefined): SolanaCluster | undefined {
  switch (value?.trim().toLowerCase()) {
    case "mainnet":
    case "mainnet-beta":
      return "mainnet-beta";
    case "devnet":
      return "devnet";
    case "testnet":
      return "testnet";
    case "local":
    case "localnet":
    case "localhost":
      return "localnet";
    default:
      return undefined;
  }
}

/**
 * Which cluster the configured URL points at, inferred from its hostname.
 *
 * Hostname only -- never the full URL -- so a key in the query string is
 * never inspected or retained. Most providers name the cluster in the
 * host (`api.devnet.solana.com`, `devnet.<provider>.com`), but one that
 * doesn't would be read as mainnet, which is the safe way to be wrong:
 * it withholds the faucet rather than offering one that cannot work. Set
 * `VITE_SOLANA_CLUSTER` to state it outright when the URL doesn't.
 */
function inferCluster(url: string): SolanaCluster {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "mainnet-beta";
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0" || host.endsWith(".localhost")) {
    return "localnet";
  }
  if (host.includes("devnet")) return "devnet";
  if (host.includes("testnet")) return "testnet";
  return "mainnet-beta";
}

export const CLUSTER: SolanaCluster = normaliseCluster(import.meta.env.VITE_SOLANA_CLUSTER) ?? inferCluster(RPC_URL);

export const IS_LOCALNET = CLUSTER === "localnet";

/** Mainnet SOL cannot be conjured; every other cluster has a faucet of some kind. */
export const SUPPORTS_AIRDROP = CLUSTER !== "mainnet-beta";

/**
 * The `cluster` query Solana Explorer needs for a link to resolve.
 *
 * Mainnet is Explorer's default and takes no parameter. A local validator
 * is unknown to Explorer entirely, so it gets the `custom` cluster with
 * the RPC URL passed through -- safe to embed precisely because that
 * branch is localnet-only, where the URL is `127.0.0.1` and carries no
 * credential.
 */
export function explorerClusterQuery(): string {
  if (CLUSTER === "mainnet-beta") return "";
  if (IS_LOCALNET) return `?cluster=custom&customUrl=${encodeURIComponent(RPC_URL)}`;
  return `?cluster=${CLUSTER}`;
}

/** `https://devnet.example.com/?api-key=REDACTED` -- for the rare case a URL has to be shown to a human. */
export function redactRpcUrl(url: string = RPC_URL): string {
  try {
    const parsed = new URL(url);
    for (const key of parsed.searchParams.keys()) parsed.searchParams.set(key, "REDACTED");
    return parsed.toString();
  } catch {
    return "(unparseable RPC URL)";
  }
}
