/**
 * Turns a failed contract call into the contract's own error name and a
 * sentence a person can act on.
 *
 * The names are the Solana program's error codes, unchanged, so anything
 * that already branched on one (TakeTest treats `AlreadyLocked` as
 * success) keeps the same condition. The messages are the `#[msg]`
 * strings from errors.rs.
 */

import { isError, type Interface } from "ethers";
import { DecExam__factory } from "./generated/typechain";

const MESSAGES: Record<string, string> = {
  InvalidQuestionCount: "Question count must be greater than zero",
  TooManyItems: "Too many signers or questions provided (exceeds program maximum)",
  InvalidThreshold: "Threshold must be between 1 and the number of signers",
  UnauthorizedSigner: "Signer is not authorized for this test session",
  AlreadyApproved: "Signer has already approved this unlock",
  AlreadyUnlocked: "Session is already unlocked",
  UnlockConditionsNotMet: "Unlock conditions not yet met: need both signer threshold and start time",
  SessionNotUnlocked: "Session must be unlocked before answers can be submitted",
  ExamWindowClosed: "The exam window has closed",
  ExamWindowStillOpen: "The exam window has not closed yet",
  WrongQuestionIndex: "Submitted question index is out of range for this test",
  SubmissionLocked: "This submission is already locked; no further answers can be submitted",
  AlreadyLocked: "This submission has already been locked",
  TestNotEnded: "The test has not ended yet",
  AnswerKeyMismatch: "Provided answer key does not match the committed hash",
  InvalidChunk: "Answer key chunk starts at the wrong index",
  TooManyAnswerKeyEntries: "Answer key chunk would exceed the question count",
  KeyNotRevealed: "The answer key has not been fully revealed yet",
  AlreadyScored: "This submission has already been scored",
  RegistrationClosed: "Student registration is closed once the test has ended",
  NameTooLong: "Student name exceeds the maximum allowed length",
  SessionNameTooLong: "Session name exceeds the maximum allowed length",
  ContentKeyNotUnlocked: "Session must be unlocked before the content key can be revealed",
  ContentKeyAlreadyRevealed: "Content key has already been revealed",
  ContentKeyMismatch: "Provided content key does not match the committed hash",
  RevealApprovalsNotMet: "Not enough signer approvals yet to reveal the answer key",
  InvalidDuration: "Exam duration must be positive and fit a u16 of seconds",
  InvalidDisputeWindow: "Dispute window is outside the allowed range",
  FundingTooLarge: "Student funding exceeds the per-student cap",
  ReservedAnswerByte: "0xFF is reserved to mean 'unanswered' and cannot be an answer key byte",
  SessionHasCandidates: "Session still has registered candidates",
  ResultsAlreadyPublished: "Results have already been published for this session",
  ResultsNotPublished: "Results have not been published yet",
  ResultsIncomplete: "Not every registered candidate has been scored",
  DisputeWindowOpen: "The dispute window has not closed yet",
  DuplicateSigner: "The signer set contains a duplicate address",
  // EVM adaptations: Anchor framework failures on Solana, named errors here.
  SessionAlreadyExists: "A test already exists with this id",
  SessionIdRetired: "This test id belonged to a test that has been closed and cannot be reused",
  SessionNotFound: "No test exists with this id",
  RollNumberTaken: "This roll number is already registered for this test",
  CandidateAlreadyRegistered: "This student is already registered for this test",
  NotRegistered: "Not registered for this test",
  InvalidCandidate: "The student address is not valid",
  ResultsAlreadyOpened: "Results have already been opened for this test",
  ResultsNotOpened: "Results have not been opened yet",
  FundingMismatch: "The amount sent does not match the funding requested",
  FundingTransferFailed: "Sending funds to the student's wallet failed",
  // Declared by the Merkle library. The contract reports a full tree as
  // TooManyItems before the library is reached, so this is never seen.
  TreeFull: "The results tree is full",
};

const decExamInterface: Interface = DecExam__factory.createInterface();

/** Revert data, wherever this provider or wallet chose to put it. */
function revertData(err: unknown): string | null {
  const seen = new Set<unknown>();
  const queue: unknown[] = [err];
  while (queue.length > 0) {
    const item = queue.shift();
    if (!item || typeof item !== "object" || seen.has(item)) continue;
    seen.add(item);
    const o = item as Record<string, unknown>;
    if (typeof o.data === "string" && /^0x[0-9a-fA-F]{8,}$/.test(o.data)) return o.data;
    queue.push(o.data, o.error, o.info, o.cause, o.revert);
  }
  return null;
}

/**
 * The DecExam custom error a failed call reverted with, e.g.
 * `"AlreadyLocked"`, or null if it failed for another reason (rejected in
 * the wallet, out of funds, network).
 */
export function decExamErrorName(err: unknown): string | null {
  if (isError(err, "CALL_EXCEPTION") && err.revert?.name && err.revert.name in MESSAGES) return err.revert.name;
  const data = revertData(err);
  if (!data) return null;
  try {
    return decExamInterface.parseError(data)?.name ?? null;
  } catch {
    return null;
  }
}

/** A sentence for the user. Falls back to the underlying message for non-contract failures. */
export function describeEvmError(err: unknown): string {
  const name = decExamErrorName(err);
  if (name) return MESSAGES[name] ?? name;
  if (isError(err, "ACTION_REJECTED")) return "The request was rejected in the wallet";
  if (isError(err, "INSUFFICIENT_FUNDS")) return "This wallet does not have enough AVAX to pay for the transaction";
  if (err instanceof Error) return (err as { shortMessage?: string }).shortMessage ?? err.message;
  return String(err);
}

export const DEC_EXAM_ERROR_NAMES = Object.keys(MESSAGES);
