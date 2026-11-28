/**
 * The app shell as one module, so the wallet provider and both layouts
 * load as a single chunk.
 *
 * They are always needed together -- every route under ChainProviders
 * renders one of the two layouts -- and importing them separately would
 * make the first navigation into the app a three-request waterfall
 * instead of one.
 */
export { default as ChainProviders } from "./ChainProviders";
export { default as Layout } from "./Layout";
export { default as PublicLayout } from "./PublicLayout";
