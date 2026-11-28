/**
 * The contract's lifecycle calls, as values that can be collected and
 * sent together.
 *
 * On Solana this file built `TransactionInstruction`s, and a page pushed
 * several into one transaction (unlock + reveal the paper key; end +
 * approve + reveal the answer key). An EVM transaction carries one call,
 * so the same grouping goes through the contract's `multicall`, which
 * runs a list of calls atomically as the caller. A page still writes
 *
 *   const calls = [];
 *   if (!session.isUnlocked) calls.push(unlockSession(sessionId));
 *   if (paperKey) calls.push(revealContentKey(sessionId, paperKey));
 *   const receipt = await sendTx(() => sendCalls(examFor(signer), calls));
 *
 * and gets one wallet approval and all-or-nothing execution, as before.
 *
 * The builders take only what the contract needs. Every account the
 * Anchor versions threaded through (authority, rent payer, registration
 * and submission PDAs, the accumulator) is gone: the contract finds its
 * own storage, and `msg.sender` is the only identity there is.
 *
 * The batch senders at the bottom (`scoreSubmissions`, `closeCandidates`,
 * `removeStudents`, `registerStudents`) split a class across as many
 * transactions as block gas requires and report per-student outcomes.
 *
 * Node-safe: the contract handle is always an argument. Pass `readExam`
 * for reads and `examFor(signer)` for writes, both from chain.ts.
 */

import type { BaseContract, ContractTransactionReceipt, ContractTransactionResponse } from "ethers";
import type { DecExam, IDecExam } from "./evm/generated/typechain";
import { CLOSE_CHUNK, REGISTER_CHUNK, SCORE_CHUNK, fetchRoster } from "./evm/batching";
import { toHex } from "./evm/encoding";
import { toRosterRow, type RosterRow } from "./sessionShape";
import { sendChunks, type BatchProgress, type BatchSendResult } from "./txDriver";

/* ------------------------------------------------------------------ */
/* Calls                                                               */
/* ------------------------------------------------------------------ */

/**
 * One contract call, not yet sent. Opaque on purpose: build them with
 * the functions below, which is where the argument types are checked.
 */
export type ExamCall = { readonly name: string; readonly args: readonly unknown[] };

const call = (name: string, ...args: unknown[]): ExamCall => ({ name, args });

/** A listed signer records their approval to unlock. */
export const approveUnlock = (sessionId: string) => call("approveUnlock", sessionId);

/** Flips the test to Unlocked once the approval threshold and the start time are both met. Anyone may call. */
export const unlockSession = (sessionId: string) => call("unlockSession", sessionId);

/** Authority only: publishes the 32-byte key that decrypts the question paper. */
export const revealContentKey = (sessionId: string, key: Uint8Array) =>
  call("revealContentKey", sessionId, toHex(key));

/** Flips the test to Ended once the exam window has closed. Anyone may call. */
export const endTest = (sessionId: string) => call("endTest", sessionId);

/** A listed signer records their approval to reveal the answer key. */
export const approveReveal = (sessionId: string) => call("approveReveal", sessionId);

/**
 * Authority only: reveals the whole answer key (one byte per question)
 * with the salt it was committed under. The contract accepts the key in
 * chunks; the app always sends it in one, starting at index 0, since 120
 * bytes fit a transaction with room to spare.
 */
export const revealAnswerKey = (sessionId: string, key: Uint8Array, salt: Uint8Array) =>
  call("revealAnswerKey", sessionId, 0, toHex(key), toHex(salt));

/** Authority only: opens the results tree that scoring appends to. */
export const openResults = (sessionId: string) => call("openResults", sessionId);

/** Authority only: publishes the results root once every registered student is in the tree. */
export const publishResults = (sessionId: string) => call("publishResults", sessionId);

/** Authority only, and only before the test is unlocked. */
export const removeStudent = (sessionId: string, rollNumber: number) =>
  call("removeStudent", sessionId, rollNumber);

/** Deletes one student's records after the dispute window. Anyone may call. */
export const closeCandidate = (sessionId: string, rollNumber: number) =>
  call("closeCandidate", sessionId, rollNumber);

/** Authority only: retires the test. Its id can never be reused. */
export const closeSession = (sessionId: string) => call("closeSession", sessionId);

/** Authority only: lengthens the dispute window. It can never be shortened. */
export const extendDisputeWindow = (sessionId: string, newWindowSeconds: number) =>
  call("extendDisputeWindow", sessionId, newWindowSeconds);

/**
 * Sends `calls` as one transaction: directly when there is one (cheaper,
 * and a wallet shows the real function name), through `multicall` when
 * there are several. Resolves once the transaction is broadcast; pass
 * the thunk to `sendTx` to wait for the receipt with progress.
 *
 * `multicall` is not payable, so funding students cannot ride in a
 * bundle: that is `registerStudents` below.
 */
export function sendCalls(exam: DecExam, calls: readonly ExamCall[]): Promise<ContractTransactionResponse> {
  if (calls.length === 0) return Promise.reject(new Error("nothing to send"));
  if (calls.length === 1) {
    const [{ name, args }] = calls;
    return (exam as unknown as BaseContract).getFunction(name)(...args) as Promise<ContractTransactionResponse>;
  }
  return exam.multicall(calls.map((c) => exam.interface.encodeFunctionData(c.name as never, c.args as never)));
}

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

/** A roster row tagged with the test it belongs to. */
export type SubmissionRow = RosterRow & { sessionId: string };

/**
 * Every student registered for a test with the state of their paper,
 * sorted by roll number. One paged view call per 200 students, in place
 * of the `getProgramAccounts` scan this used to be.
 *
 * A registration and a submission are one record on this chain: every
 * registered student has a row, and `attempted` says whether they sat
 * the paper (locked, or at least one answer recorded -- the rule the
 * scorer uses).
 */
export async function listSubmissions(exam: DecExam, sessionId: string): Promise<SubmissionRow[]> {
  const rows = await fetchRoster(exam, sessionId);
  const normalized = sessionId.toLowerCase();
  return rows.map((r) => ({ ...toRosterRow(r), sessionId: normalized }));
}

/**
 * How many leaves the session's results accumulator holds, or null if
 * `openResults` has not been called yet.
 */
export async function accumulatorCount(exam: DecExam, sessionId: string): Promise<number | null> {
  const acc = await exam.getAccumulator(sessionId);
  return acc.open ? Number(acc.count) : null;
}

/* ------------------------------------------------------------------ */
/* Batches                                                             */
/* ------------------------------------------------------------------ */

export type BatchOptions = {
  onProgress?: (progress: BatchProgress) => void;
  onHash?: (txHash: string, chunkIndex: number) => void;
};

export type ExamBatchResult = BatchSendResult<ContractTransactionReceipt>;

/**
 * How many `removeStudent` calls go in one `multicall`. Removal deletes
 * storage, so it is cheap; this is a ceiling on wallet-prompt size more
 * than on gas.
 */
export const REMOVE_CHUNK = 40;

/**
 * Scores the given candidates (addresses), `SCORE_CHUNK` per transaction.
 * Leaf indices in the results tree follow this order. `itemStatus[i]` is
 * the fate of `candidates[i]`.
 */
export function scoreSubmissions(
  exam: DecExam,
  sessionId: string,
  candidates: readonly string[],
  opts: BatchOptions = {}
): Promise<ExamBatchResult> {
  return sendChunks(candidates, SCORE_CHUNK, (part) => exam.scoreSubmissions(sessionId, part), opts);
}

/** Deletes the records of the given roll numbers after the dispute window, `CLOSE_CHUNK` per transaction. */
export function closeCandidates(
  exam: DecExam,
  sessionId: string,
  rollNumbers: readonly number[],
  opts: BatchOptions = {}
): Promise<ExamBatchResult> {
  return sendChunks(rollNumbers, CLOSE_CHUNK, (part) => exam.closeCandidates(sessionId, part), opts);
}

/** Removes the given roll numbers from a test that has not been unlocked, `REMOVE_CHUNK` per transaction. */
export function removeStudents(
  exam: DecExam,
  sessionId: string,
  rollNumbers: readonly number[],
  opts: BatchOptions = {}
): Promise<ExamBatchResult> {
  return sendChunks(
    rollNumbers,
    REMOVE_CHUNK,
    (part) =>
      sendCalls(
        exam,
        part.map((roll) => removeStudent(sessionId, roll))
      ),
    opts
  );
}

/**
 * Registers and funds students, `REGISTER_CHUNK` per transaction. Each
 * transaction carries the sum of its students' `fundWei` as `msg.value`,
 * which the contract forwards to their wallets.
 *
 * registrationBatch.ts is the caller that also issues exam codes and
 * derives the wallets; use that from a page.
 */
export function registerStudents(
  exam: DecExam,
  sessionId: string,
  students: readonly IDecExam.StudentInputStruct[],
  opts: BatchOptions = {}
): Promise<ExamBatchResult> {
  return sendChunks(
    students,
    REGISTER_CHUNK,
    (part) => {
      const value = part.reduce((sum, s) => sum + BigInt(s.fundWei), 0n);
      return exam.registerStudents(sessionId, part, { value });
    },
    opts
  );
}
