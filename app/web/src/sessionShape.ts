/**
 * The shapes the app holds a test and a student's paper in, and the
 * conversions from what the contract returns.
 *
 * The contract's views (`SessionView`, `CandidateView`, `RosterEntry`)
 * come back from ethers as tuples of bigints and hex strings. Pages do
 * arithmetic on timestamps and index into answer bytes on every render,
 * so they are converted once, here, into plain values:
 *
 *   - anything that fits a JS number is a `number` (every counter, every
 *     timestamp in seconds, every bitmap). Only `testId` stays a bigint:
 *     it is a u64 a creator may have chosen freely.
 *   - addresses are checksummed `0x` strings; a session is its lowercase
 *     `0x` + 64 hex id.
 *   - byte fields are `Uint8Array`, so `revealedAnswerKey[i]` and
 *     `submission.answers[i]` are numbers, exactly as they were when
 *     these were Borsh `Vec<u8>`s, and they go straight into the hashing
 *     in answerKey.ts and merkleResults.ts.
 *
 * Node-safe (no `import.meta.env`, no provider), so the conversions are
 * shared by the browser, the tests and the scripts.
 */

import { getAddress, getBytes } from "ethers";
import type { IDecExam } from "./evm/generated/typechain";

/** `TestStatus` in the contract, by the lowercase names the UI has always branched on. */
export type SessionStatus = "created" | "unlocked" | "ended" | "completed";

const STATUS_BY_INDEX: readonly SessionStatus[] = ["created", "unlocked", "ended", "completed"];

export function sessionStatusFrom(status: bigint | number): SessionStatus {
  const name = STATUS_BY_INDEX[Number(status)];
  if (!name) throw new Error(`unknown test status ${status}`);
  return name;
}

export type TestSessionAccount = {
  /** Lowercase `0x` + 64 hex. What the route parameter, the stores and the API key on. */
  sessionId: string;
  /** The u64 the creator picked; with `authority` it determines `sessionId`. */
  testId: bigint;
  /** Checksummed address of the creator. Also pays for everything: there is no separate rent payer. */
  authority: string;
  name: string;
  /** Checksummed addresses. Bit `i` of either bitmap is `signers[i]`. */
  signers: string[];
  threshold: number;
  approvalBitmap: number;
  revealThreshold: number;
  revealApprovalBitmap: number;
  /** Unix seconds. */
  startTime: number;
  isUnlocked: boolean;
  questionCount: number;
  durationSeconds: number;
  questionsContentHash: Uint8Array;
  questionsUri: string;
  contentKeyCommitment: Uint8Array;
  /** All zeros until `contentKeyRevealed`. */
  questionsDecryptionKey: Uint8Array;
  contentKeyRevealed: boolean;
  answerKeyCommitment: Uint8Array;
  /** One byte per question once `keyRevealed`; empty before. */
  revealedAnswerKey: Uint8Array;
  keyRevealed: boolean;
  salt: Uint8Array;
  status: SessionStatus;
  disputeWindowSeconds: number;
  /** Students ever registered and not removed. Not decremented by `closeCandidate`. */
  submissionsCount: number;
  resultsCount: number;
  resultsRoot: Uint8Array;
  /** Unix seconds, or 0 while results are unpublished. */
  resultsPublishedAt: number;
};

export type CandidateSubmissionAccount = {
  /** Checksummed address of the student's derived wallet. */
  candidate: string;
  rollNumber: number;
  name: string;
  /** One byte per question; `UNANSWERED_BYTE` where nothing was submitted. */
  answers: Uint8Array;
  /** Seconds since `startTime` each answer was last written, per question. */
  timestamps: number[];
  locked: boolean;
  score: number;
  scored: boolean;
  /** Locked, or at least one answer recorded: the rule the scorer uses. */
  attempted: boolean;
};

/** A roster row: a registration plus the state of its paper, without the paper itself. */
export type RosterRow = {
  rollNumber: number;
  /** Checksummed address of the student's derived wallet. */
  candidate: string;
  name: string;
  locked: boolean;
  score: number;
  scored: boolean;
  attempted: boolean;
};

/** A session the contract knows about, or null for an id never created or since closed. */
export function toSessionAccount(view: IDecExam.SessionViewStructOutput): TestSessionAccount | null {
  if (!view.exists) return null;
  return {
    sessionId: view.sessionId.toLowerCase(),
    testId: view.testId,
    authority: getAddress(view.authority),
    name: view.name,
    signers: view.signers.map((s) => getAddress(s)),
    threshold: Number(view.threshold),
    approvalBitmap: Number(view.approvalBitmap),
    revealThreshold: Number(view.revealThreshold),
    revealApprovalBitmap: Number(view.revealApprovalBitmap),
    startTime: Number(view.startTime),
    isUnlocked: view.isUnlocked,
    questionCount: Number(view.questionCount),
    durationSeconds: Number(view.durationSeconds),
    questionsContentHash: getBytes(view.questionsContentHash),
    questionsUri: view.questionsUri,
    contentKeyCommitment: getBytes(view.contentKeyCommitment),
    questionsDecryptionKey: getBytes(view.questionsDecryptionKey),
    contentKeyRevealed: view.contentKeyRevealed,
    answerKeyCommitment: getBytes(view.answerKeyCommitment),
    revealedAnswerKey: getBytes(view.revealedAnswerKey),
    keyRevealed: view.keyRevealed,
    salt: getBytes(view.salt),
    status: sessionStatusFrom(view.status),
    disputeWindowSeconds: Number(view.disputeWindowSeconds),
    submissionsCount: Number(view.submissionsCount),
    resultsCount: Number(view.resultsCount),
    resultsRoot: getBytes(view.resultsRoot),
    resultsPublishedAt: Number(view.resultsPublishedAt),
  };
}

/** A student's paper, or null if nobody is registered at that roll number or address. */
export function toCandidateAccount(view: IDecExam.CandidateViewStructOutput): CandidateSubmissionAccount | null {
  if (!view.exists) return null;
  return {
    candidate: getAddress(view.candidate),
    rollNumber: Number(view.rollNumber),
    name: view.name,
    answers: getBytes(view.answers),
    timestamps: view.timestamps.map(Number),
    locked: view.locked,
    score: Number(view.score),
    scored: view.scored,
    attempted: view.attempted,
  };
}

export function toRosterRow(entry: IDecExam.RosterEntryStructOutput): RosterRow {
  return {
    rollNumber: Number(entry.rollNumber),
    candidate: getAddress(entry.candidate),
    name: entry.name,
    locked: entry.locked,
    score: Number(entry.score),
    scored: entry.scored,
    attempted: entry.attempted,
  };
}

/** Whether two addresses are the same account, whatever case either was written in. */
export function sameAddress(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

function popcount(byte: number): number {
  let n = byte & 0xff;
  let count = 0;
  while (n) {
    n &= n - 1;
    count++;
  }
  return count;
}

/** How many signers have approved unlocking. Bit `i` of the bitmap is `signers[i]`. */
export function unlockApprovalCount(session: TestSessionAccount): number {
  return popcount(session.approvalBitmap);
}

/** The signers who have approved unlocking, in signer order. */
export function unlockApprovers(session: TestSessionAccount): string[] {
  return session.signers.filter((_, i) => (session.approvalBitmap & (1 << i)) !== 0);
}

/** The signers who have approved revealing the answer key, in signer order. */
export function revealApprovers(session: TestSessionAccount): string[] {
  return session.signers.filter((_, i) => (session.revealApprovalBitmap & (1 << i)) !== 0);
}

export function revealApprovalCount(session: TestSessionAccount): number {
  return popcount(session.revealApprovalBitmap);
}

/**
 * The accepted answer for one question, in the list-of-encodings shape
 * the grading code takes, or null before the key is revealed.
 */
export function acceptedAnswersFor(session: TestSessionAccount, questionIndex: number): Uint8Array[] | null {
  const byte = session.revealedAnswerKey[questionIndex];
  return byte === undefined ? null : [new Uint8Array([byte])];
}

/** The byte the contract stores for a question nobody answered. */
export const UNANSWERED_BYTE = 0xff;

/** What a student submitted for one question, or null if they left it blank. */
export function submittedAnswerFor(
  submission: Pick<CandidateSubmissionAccount, "answers">,
  questionIndex: number
): Uint8Array | null {
  const byte = submission.answers[questionIndex];
  if (byte === undefined || byte === UNANSWERED_BYTE) return null;
  return new Uint8Array([byte]);
}
