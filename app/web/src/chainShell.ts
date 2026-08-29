/**
 * Barrel for the three modules that make up the authenticated app shell:
 * the Solana provider stack and the two layouts that render beneath it.
 *
 * They are grouped into one module purely so the bundler emits them as a
 * single lazy chunk. App.tsx loads all three through this file, so the
 * second and third `import()` resolve from the module cache rather than
 * hitting the network -- had each been its own lazy boundary, the router
 * would have had to fetch the providers, render them, and only *then*
 * discover it needed the layout, turning one round trip into two on
 * exactly the connections that can least afford it.
 *
 * Nothing else should import from here; import the modules directly.
 */
export { default as SolanaProviders } from "./SolanaProviders";
export { default as Layout } from "./Layout";
export { default as PublicLayout } from "./PublicLayout";
