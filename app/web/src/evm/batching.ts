/**
 * Sending a class's worth of work in as few wallet approvals as a block
 * allows.
 *
 * On Solana the limit was transaction size (about four registrations per
 * transaction). On the EVM it is block gas: `registerStudents` and
 * `scoreSubmissions` take a whole array, and these helpers split a class
 * into chunks that fit a block with room to spare.
 *
 * Each chunk is atomic, but chunks are separate transactions: a failure
 * part-way leaves the earlier chunks landed. Callers get the receipts of
 * what landed so the UI can resume from the first chunk that did not.
 */

import type { ContractTransactionReceipt } from "ethers";
import type { DecExam, IDecExam } from "./generated/typechain";

/**
 * Chunk sizes, from the gas figures the contract's test suite prints for
 * the worst case (a 120-question paper): about 150k gas per registration
 * and 240k per score. Each stays under roughly 5M gas per transaction.
 */
export const REGISTER_CHUNK = 30;
export const SCORE_CHUNK = 20;
export const CLOSE_CHUNK = 40;

export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (size < 1) throw new Error("chunk size must be at least 1");
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export type ChunkProgress = { done: number; total: number; txHash: string };

async function landed(tx: { wait(): Promise<ContractTransactionReceipt | null> }): Promise<ContractTransactionReceipt> {
  const receipt = await tx.wait();
  if (!receipt) throw new Error("transaction was dropped before it was mined");
  return receipt;
}

/** Registers and funds a class. `msg.value` for each chunk is the sum of its `fundWei`. */
export async function registerStudentsInChunks(
  exam: DecExam,
  sessionId: string,
  students: IDecExam.StudentInputStruct[],
  onProgress?: (p: ChunkProgress) => void
): Promise<ContractTransactionReceipt[]> {
  const receipts: ContractTransactionReceipt[] = [];
  let done = 0;
  for (const part of chunk(students, REGISTER_CHUNK)) {
    const value = part.reduce((sum, s) => sum + BigInt(s.fundWei), 0n);
    const receipt = await landed(await exam.registerStudents(sessionId, part, { value }));
    receipts.push(receipt);
    done += part.length;
    onProgress?.({ done, total: students.length, txHash: receipt.hash });
  }
  return receipts;
}

/** Scores every candidate given, in order. Leaf indices follow this order. */
export async function scoreSubmissionsInChunks(
  exam: DecExam,
  sessionId: string,
  candidates: string[],
  onProgress?: (p: ChunkProgress) => void
): Promise<ContractTransactionReceipt[]> {
  const receipts: ContractTransactionReceipt[] = [];
  let done = 0;
  for (const part of chunk(candidates, SCORE_CHUNK)) {
    const receipt = await landed(await exam.scoreSubmissions(sessionId, part));
    receipts.push(receipt);
    done += part.length;
    onProgress?.({ done, total: candidates.length, txHash: receipt.hash });
  }
  return receipts;
}

/** Reclaims candidates' storage after the dispute window. */
export async function closeCandidatesInChunks(
  exam: DecExam,
  sessionId: string,
  rollNumbers: number[],
  onProgress?: (p: ChunkProgress) => void
): Promise<ContractTransactionReceipt[]> {
  const receipts: ContractTransactionReceipt[] = [];
  let done = 0;
  for (const part of chunk(rollNumbers, CLOSE_CHUNK)) {
    const receipt = await landed(await exam.closeCandidates(sessionId, part));
    receipts.push(receipt);
    done += part.length;
    onProgress?.({ done, total: rollNumbers.length, txHash: receipt.hash });
  }
  return receipts;
}

/** Reads a whole roster, page by page. */
export async function fetchRoster(exam: DecExam, sessionId: string, pageSize = 200) {
  const total = Number(await exam.rosterCount(sessionId));
  const rows: IDecExam.RosterEntryStructOutput[] = [];
  for (let offset = 0; offset < total; offset += pageSize) {
    rows.push(...(await exam.getRoster(sessionId, offset, pageSize)));
  }
  return rows.sort((a, b) => Number(a.rollNumber - b.rollNumber));
}

/** Reads every session, page by page, skipping ones that have been closed. */
export async function fetchSessions(exam: DecExam, pageSize = 50) {
  const total = Number(await exam.sessionCount());
  const rows: IDecExam.SessionViewStructOutput[] = [];
  for (let offset = 0; offset < total; offset += pageSize) {
    rows.push(...(await exam.getSessions(offset, pageSize)));
  }
  return rows.filter((s) => s.exists);
}
