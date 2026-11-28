/**
 * Where issued exam codes are kept.
 *
 * In every deployed build that is the server (testListingApi.ts): the
 * creator's browser generates a code per student, the API stores it
 * against the seat, and the slips page reads them back to print.
 *
 * `vite dev` against a local Hardhat node has no API and no database
 * (see localDev.ts). There, and only there, the same three operations
 * are served from this browser's localStorage, so a class can be
 * registered and its slips printed with nothing else running. Codes kept
 * this way never leave the machine and are worth nothing off the local
 * chain.
 *
 * Both backends keep the one rule that matters: **a seat's stored code is
 * never overwritten.** The student's wallet address is derived from the
 * code and written into the registration, so replacing a code strands
 * whoever holds the old slip. Storing is therefore insert-if-absent, and
 * callers read the codes back rather than trusting what they sent.
 *
 * Vite-only.
 */

import { normalizeSessionId } from "./evm/encoding";
import { isLocalDev } from "./localDev";
import { deleteExamCodes, fetchExamCodes, storeExamCodes, type IssuedExamCode } from "./testListingApi";

const LOCAL_KEY = "decexam:local-dev:exam-codes";

type LocalStore = Record<string, Record<string, string>>; // session id -> roll -> code

function readLocal(): LocalStore {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_KEY) ?? "{}") as LocalStore;
  } catch {
    return {};
  }
}

function writeLocal(all: LocalStore): void {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
}

/** Stores codes for seats that have none yet. Existing codes are left exactly as they are. */
export async function storeIssuedExamCodes(sessionId: string, codes: IssuedExamCode[]): Promise<void> {
  const key = normalizeSessionId(sessionId);
  if (!isLocalDev) {
    await storeExamCodes(key, codes);
    return;
  }
  const all = readLocal();
  const seats = (all[key] ??= {});
  for (const { rollNumber, code } of codes) seats[String(rollNumber)] ??= code;
  writeLocal(all);
}

/** Every code issued for a test, by roll number. */
export async function fetchIssuedExamCodes(sessionId: string): Promise<IssuedExamCode[]> {
  const key = normalizeSessionId(sessionId);
  if (!isLocalDev) return (await fetchExamCodes(key)).items;
  return Object.entries(readLocal()[key] ?? {})
    .map(([roll, code]) => ({ rollNumber: Number(roll), code }))
    .sort((a, b) => a.rollNumber - b.rollNumber);
}

/**
 * Deletes the codes of removed seats. Must follow every student removal:
 * roll numbers are reused, and a code left behind would be handed to
 * whoever next takes that roll while the previous holder's slip still
 * derives their wallet.
 */
export async function deleteIssuedExamCodes(sessionId: string, rollNumbers: number[]): Promise<void> {
  const key = normalizeSessionId(sessionId);
  if (!isLocalDev) {
    await deleteExamCodes(key, rollNumbers);
    return;
  }
  const all = readLocal();
  const seats = all[key];
  if (!seats) return;
  for (const roll of rollNumbers) delete seats[String(roll)];
  writeLocal(all);
}
