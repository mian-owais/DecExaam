/**
 * Explaining a failed chain call.
 *
 * Node-safe. Pages import these through chain.ts.
 */

import { isError } from "ethers";
import { decExamErrorName, describeEvmError } from "./evm/errors";
import { describeError as describePlainError } from "./errors";

/**
 * Chain-aware counterpart to errors.ts's `describeError`.
 *
 * A contract rejection reads `Name: sentence`, the form the Anchor errors
 * had, so messages the UI already shows keep their shape. A rejection in
 * the wallet and an empty balance get their own sentences. Everything
 * else falls back to ethers' one-line `shortMessage` rather than its
 * full message, which embeds the whole transaction as JSON.
 */
export function describeError(err: unknown): string {
  const name = decExamErrorName(err);
  if (name) return `${name}: ${describeEvmError(err)}`;
  if (isError(err, "ACTION_REJECTED") || isError(err, "INSUFFICIENT_FUNDS")) return describeEvmError(err);
  const short = (err as { shortMessage?: unknown } | null)?.shortMessage;
  if (typeof short === "string" && short.trim()) return short.trim();
  return describePlainError(err);
}

/**
 * The contract's own error name (e.g. "AlreadyLocked", "SessionNotUnlocked",
 * "ExamWindowClosed") if `err` is a genuine on-chain rejection, or `null`
 * for anything else -- notably a real network-level failure. Used by
 * TakeTest.tsx's offline retry logic to tell "this can never succeed,
 * stop retrying and tell the student" apart from "this just needs the
 * network back, keep the pending marker."
 *
 * The names are the Solana program's error codes, unchanged.
 */
export function chainErrorCode(err: unknown): string | null {
  return decExamErrorName(err);
}

/** Whether the user dismissed the wallet's confirmation rather than the transaction failing. */
export function isUserRejection(err: unknown): boolean {
  // `isError` hands back its argument when that is null or undefined.
  return isError(err, "ACTION_REJECTED") === true;
}
