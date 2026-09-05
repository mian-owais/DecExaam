/**
 * The non-chain-aware counterpart to solana.ts's own `describeError`.
 *
 * That version also unwraps Anchor's `AnchorError` into a program error
 * code, which requires importing `@coral-xyz/anchor` -- fine for pages
 * that already talk to the chain, but importing it here would pull the
 * whole wallet-adapter/web3.js bundle into every admin/editor/blog page,
 * which deliberately sit outside SolanaProviders precisely because they
 * never touch chain data (see App.tsx's routing comment). Plain API/fetch
 * errors from adminApi.ts/blogApi.ts are always ordinary `Error`s, so the
 * simple fallback here is all they ever need.
 */
export function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
