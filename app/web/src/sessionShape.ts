import type { PublicKey } from "@solana/web3.js";
import type { CandidateSubmissionAccount, TestSessionAccount } from "./hooks";

/**
 * Small reads over the account types that several pages share, so the bit
 * twiddling (approvals are bitmaps) and the sentinel (`0xFF` means
 * unanswered) live in one place rather than being re-derived at each call
 * site.
 */

/** Bits set in a `u8` bitmap. */
function popcount(byte: number): number {
  let n = byte & 0xff;
  let count = 0;
  while (n) {
    n &= n - 1;
    count++;
  }
  return count;
}

/** How many listed signers have approved the unlock. */
export function unlockApprovalCount(session: TestSessionAccount): number {
  return popcount(session.approvalBitmap);
}

/**
 * Which signers have approved the unlock.
 *
 * Positional: bit *i* corresponds to `signers[i]`, which is why
 * `initialize_test_session_v2` refuses a duplicate signer set -- a repeated
 * pubkey would make two bits indistinguishable.
 */
export function unlockApprovers(session: TestSessionAccount): PublicKey[] {
  return session.signers.filter((_, i) => (session.approvalBitmap & (1 << i)) !== 0);
}

/** Which signers have approved revealing the answer key. Positional like `unlockApprovers`. */
export function revealApprovers(session: TestSessionAccount): PublicKey[] {
  return session.signers.filter((_, i) => (session.revealApprovalBitmap & (1 << i)) !== 0);
}

/** How many have approved revealing the answer key. */
export function revealApprovalCount(session: TestSessionAccount): number {
  return popcount(session.revealApprovalBitmap);
}

/** How many approvals the reveal needs before `reveal_answer_key_v2` will run. */
export function revealThresholdOf(session: TestSessionAccount): number {
  return session.revealThreshold;
}

/** How many answer-key bytes have been revealed so far; complete at `questionCount`. */
export function revealedKeyLength(session: TestSessionAccount): number {
  return session.revealedAnswerKey.length;
}

/**
 * The accepted answer byte for one question, or `null` if that question
 * has not been revealed yet. An array so a caller can compare against
 * "any accepted variant" without caring that there is exactly one: mcq and
 * trueFalse are the only question types and both encode to one byte.
 */
export function acceptedAnswersFor(session: TestSessionAccount, questionIndex: number): Uint8Array[] | null {
  const byte = session.revealedAnswerKey[questionIndex];
  return byte === undefined ? null : [new Uint8Array([byte])];
}

/** Mirrors `UNANSWERED` in state.rs, duplicated here to keep this module free of app imports. */
const UNANSWERED_BYTE = 0xff;

/** A candidate's answer to one question, or `null` if unanswered (the reserved byte `0xFF`). */
export function submittedAnswerFor(
  submission: CandidateSubmissionAccount,
  questionIndex: number
): Uint8Array | null {
  const byte = submission.answers[questionIndex];
  if (byte === undefined || byte === UNANSWERED_BYTE) return null;
  return new Uint8Array([byte]);
}

/** Seconds since `startTime` that a question was last answered, or 0. */
export function answeredAtFor(submission: CandidateSubmissionAccount, questionIndex: number): number {
  return submission.timestamps[questionIndex] ?? 0;
}
