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
/**
 * Falls back to the error's *name* when it carries no message, because
 * some of the most important failures carry none.
 *
 * WebCrypto is the case that cost real time: every `crypto.subtle`
 * rejection is a `DOMException` whose `message` is the empty string, so
 * a student mid-exam saw the literal text "failed to load question
 * paper:" and stopped there -- no cause, nothing to search for, nothing
 * to tell their teacher. The name ("OperationError") is the whole
 * diagnosis in that case, and it was being thrown away.
 */
export function describeError(err: unknown): string {
  if (err instanceof Error) {
    // Trimmed, not just truthy: a whitespace-only message renders as
    // blank after a colon exactly like an empty one does.
    return err.message?.trim() || err.name?.trim() || "unknown error";
  }
  if (err === null || err === undefined) return "unknown error";
  try {
    return String(err).trim() || "unknown error";
  } catch {
    // An object with a null prototype has no toString, so String()
    // throws. This runs inside catch blocks, and a describeError that
    // throws turns a handled failure into an unhandled one.
    return "unknown error";
  }
}
