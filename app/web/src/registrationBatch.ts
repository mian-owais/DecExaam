/**
 * Registering a class: the one place that issues exam codes, derives
 * each student's wallet from theirs, funds it, and puts the student on
 * the roster.
 *
 * The steps and their order are the Solana version's, because the
 * reasons for the order have not changed:
 *
 *   1. read the roster and settle who actually needs registering;
 *   2. store the exam codes **before** anything goes on-chain -- the
 *      student's address is derived from the code and written into the
 *      registration, so a registration whose code was lost is a seat
 *      nobody can ever sit in;
 *   3. send `registerStudents`, which registers a chunk of the class and
 *      forwards each student's funding in the same transaction;
 *   4. read the roster back and report what landed, rather than trusting
 *      what was sent.
 *
 * What is different is the size of the thing. A Solana transaction held
 * about four registrations, so a class was dozens of transactions signed
 * in one go against durable nonces. A block here holds thirty
 * registrations per transaction with room to spare (evm/batching.ts), so
 * a class of 150 is five transactions -- and five wallet approvals, since
 * an EVM wallet approves each transaction as it is sent.
 *
 * Vite-only.
 */

import type { Signer } from "ethers";
import { balanceOf, describeError, examFor, fetchSession, formatAvax, NATIVE_SYMBOL } from "./chain";
import { fetchTestUsage } from "./creatorApi";
import { REGISTER_CHUNK } from "./evm/batching";
import { deriveStudentWallet } from "./evm/studentWallet";
import { generateExamCode } from "./examCode";
import { fetchIssuedExamCodes, storeIssuedExamCodes } from "./examCodeStore";
import { registerStudents, type ExamBatchResult } from "./examInstructions";
import { loadFeePerGas, studentFundWeiFor } from "./fundingConfig";
import { estimateRegistrationCost } from "./gasEstimate";
import { listRegistrations, lookupRegistrationsByRoll, MAX_STUDENT_NAME_LEN } from "./rollNumber";
import { sameAddress } from "./sessionShape";
import type { IssuedExamCode } from "./testListingApi";
import type { BatchProgress } from "./txDriver";

export type RegistrationCandidate = {
  name: string;
  /** Leave undefined to be given the next free roll number. */
  rollNumber?: number;
  /** A teacher-facing label for the roll ("CS-14"). Carried through untouched; saved by the caller. */
  label?: string;
};

/**
 * How many students one registration transaction carries -- and so how
 * many wallet approvals a class takes: `ceil(students / this)`.
 */
export const STUDENTS_PER_TX_ESTIMATE = REGISTER_CHUNK;

/**
 * What the batch is doing right now, for BatchProgressPanel.
 *
 * `phase` is "preparing" with a `note` during the steps before anything
 * is sent, then one of the transaction driver's phases ("signing",
 * "confirming", "done") with `batch` carrying the counts.
 */
export type RegisterProgress = { phase: string; note?: string; batch?: BatchProgress };

export type RegistrationBatchOutcome = {
  /** Asked for, but their roll number was already on the roster. Nothing was sent for them. */
  alreadyRegistered: (RegistrationCandidate & { rollNumber: number })[];
  /** Confirmed on the roster after the batch, by reading it back. */
  landed: (RegistrationCandidate & { rollNumber: number })[];
  /** Sent (or meant to be) but not on the roster afterwards. Safe to retry: their codes are kept. */
  missed: (RegistrationCandidate & { rollNumber: number })[];
  /** The transactions, or null when there was nobody left to register. */
  sendResult: ExamBatchResult | null;
  /** The exam codes of the students who landed. */
  codes: IssuedExamCode[];
  /** AVAX, in wei, each student's wallet was funded with. */
  fundedWeiPerStudent: bigint;
  /** Roll number -> hash of the transaction that registered it. */
  txHashByRoll: Map<number, string>;
};

const utf8Length = (text: string) => new TextEncoder().encode(text).length;

/** How many student wallets are derived at once. */
const DERIVE_CONCURRENCY = 4;

/**
 * Registers `candidates` for a test.
 *
 * `signer` must be the test's authority: the contract accepts
 * registrations from nobody else, and it is that wallet's AVAX that
 * funds the students.
 *
 * `onProgress` receives each step as it starts. `onPending` receives
 * the students about to be sent, before the first transaction, so the
 * page can persist them (pendingBatchStore.ts) and offer to resume after
 * a crash. `ensureTeacherSession` proves the
 * creator to the API before the codes are stored.
 *
 * Throws -- with nothing sent -- if a name is invalid, the wallet is not
 * the authority, the plan's student limit would be exceeded, the codes
 * cannot be stored, or the wallet cannot afford the batch. Once sending
 * has begun it does not throw for a transaction that fails: the outcome
 * says who landed and who was missed.
 */
export async function runRegistrationBatch(
  signer: Signer,
  sessionId: string,
  candidates: RegistrationCandidate[],
  onProgress?: (p: RegisterProgress | null) => void,
  onPending?: (pending: RegistrationCandidate[]) => void,
  ensureTeacherSession?: () => Promise<unknown>
): Promise<RegistrationBatchOutcome> {
  for (const c of candidates) {
    if (!c.name.trim()) throw new Error("a selected student is missing a name");
    // The contract limits the name's UTF-8 bytes, not its characters.
    if (utf8Length(c.name) > MAX_STUDENT_NAME_LEN) {
      throw new Error(`"${c.name}" exceeds ${MAX_STUDENT_NAME_LEN} bytes`);
    }
  }
  if (!ensureTeacherSession) {
    throw new Error("internal error: registering students needs a teacher session to store exam codes");
  }

  const authority = await signer.getAddress();
  const session = await fetchSession(sessionId);
  if (!session) throw new Error("this test does not exist on-chain");
  if (!sameAddress(session.authority, authority)) {
    throw new Error(
      "students can only be registered by the wallet that created the test. Connect that wallet and try again."
    );
  }

  // Re-read the roster right before assigning roll numbers rather than
  // trusting the caller's state: a batch registered moments ago from
  // another tab would otherwise have its roll numbers handed out twice.
  onProgress?.({ phase: "preparing", note: "Reading the current roster..." });
  const freshRoster = await listRegistrations(sessionId);
  const taken = new Set(freshRoster.map((r) => r.rollNumber));
  let nextAuto = freshRoster.length > 0 ? Math.max(...freshRoster.map((r) => r.rollNumber)) + 1 : 1;

  const claimed = new Set<number>();
  for (const c of candidates) if (c.rollNumber !== undefined) claimed.add(c.rollNumber);
  const assigned = candidates.map((c) => {
    let rollNumber = c.rollNumber;
    if (rollNumber === undefined) {
      while (taken.has(nextAuto) || claimed.has(nextAuto)) nextAuto += 1;
      rollNumber = nextAuto;
      claimed.add(rollNumber);
    }
    return { ...c, rollNumber };
  });

  // Two rows asking for the same roll number: the first wins. The
  // contract would reject the whole chunk (`RollNumberTaken`) otherwise.
  const seenRolls = new Set<number>();
  const deduped = assigned.filter((c) => {
    if (seenRolls.has(c.rollNumber)) return false;
    seenRolls.add(c.rollNumber);
    return true;
  });

  const pending = deduped.filter((c) => !taken.has(c.rollNumber));
  const alreadyRegistered = deduped.filter((c) => taken.has(c.rollNumber)).map((c) => ({ ...c }));

  if (pending.length === 0) {
    return {
      alreadyRegistered,
      landed: [],
      missed: [],
      sendResult: null,
      codes: [],
      fundedWeiPerStudent: 0n,
      txHashByRoll: new Map(),
    };
  }

  // A value the batch can do without: a failed lookup means "no cap" and
  // registration carries on (see fetchTestUsage's own deadline).
  onProgress?.({ phase: "preparing", note: "Checking the plan's student limit..." });
  const usage = await fetchTestUsage(session.sessionId).catch(() => null);
  if (usage?.maxStudents != null && freshRoster.length + pending.length > usage.maxStudents) {
    const room = Math.max(0, usage.maxStudents - freshRoster.length);
    throw new Error(
      `this test is on the Free plan, capped at ${usage.maxStudents} students -- ${freshRoster.length} already ` +
        `registered, room for ${room} more. Ask an admin to move this account to the Extended plan to register more.`
    );
  }

  onPending?.(pending);

  // Codes first. Storing is insert-if-absent, so a retry of a partly
  // failed batch gets back the codes it stored the first time; the codes
  // used below are the ones read back, never the ones just generated.
  onProgress?.({ phase: "preparing", note: "Saving exam codes..." });
  await ensureTeacherSession();
  await storeIssuedExamCodes(
    session.sessionId,
    pending.map((c) => ({ rollNumber: c.rollNumber, code: generateExamCode() }))
  );
  const stored = await fetchIssuedExamCodes(session.sessionId);
  const codeByRoll = new Map(stored.map((i) => [i.rollNumber, i.code]));
  const unsaved = pending.filter((c) => !codeByRoll.has(c.rollNumber));
  if (unsaved.length > 0) {
    throw new Error(
      `could not save exam codes for ${unsaved.length} student(s) -- nothing was registered. ` +
        `Check you are signed in as this test's creator and that it has a listing, then try again.`
    );
  }

  const feePerGasWei = await loadFeePerGas();
  const fundPerStudent = studentFundWeiFor(
    { questionCount: session.questionCount, durationSeconds: session.durationSeconds },
    feePerGasWei
  );

  // One PBKDF2 derivation per student (600,000 rounds; up to a second
  // each on a phone). WebCrypto runs them off the main thread, so a few
  // at a time finish sooner than one at a time without starving the page;
  // all of a large class at once would just queue behind each other while
  // the progress note sat still.
  const students: { candidate: string; rollNumber: number; name: string; fundWei: bigint }[] = [];
  for (let i = 0; i < pending.length; i += DERIVE_CONCURRENCY) {
    onProgress?.({ phase: "preparing", note: `Preparing registrations (${i} of ${pending.length})...` });
    const slice = pending.slice(i, i + DERIVE_CONCURRENCY);
    const wallets = await Promise.all(
      slice.map((c) => deriveStudentWallet(session.sessionId, c.rollNumber, codeByRoll.get(c.rollNumber)!))
    );
    slice.forEach((c, k) => {
      students.push({ candidate: wallets[k].address, rollNumber: c.rollNumber, name: c.name, fundWei: fundPerStudent });
    });
  }

  onProgress?.({ phase: "preparing", note: "Checking the wallet can cover the batch..." });
  const cost = estimateRegistrationCost(pending.length, fundPerStudent, feePerGasWei);
  const balance = await balanceOf(authority);
  if (balance < cost.totalWei) {
    const perStudent = cost.totalWei / BigInt(pending.length);
    const affordable = perStudent > 0n ? Number(balance / perStudent) : 0;
    throw new Error(
      `this batch needs about ${formatAvax(cost.totalWei)} ${NATIVE_SYMBOL} ` +
        `(${formatAvax(cost.fundingWei)} to fund student wallets, plus gas), but the wallet holds ` +
        `${formatAvax(balance)} ${NATIVE_SYMBOL}. Fund it with about ${formatAvax(cost.totalWei - balance)} more ` +
        `${NATIVE_SYMBOL}, or register about ${affordable} student(s) at a time. Nothing was registered.`
    );
  }

  // There is no separate simulation step: ethers estimates gas for each
  // transaction before the wallet is asked to sign, so a chunk that would
  // revert (a roll number taken in the last few seconds, funding over the
  // cap) fails there, with the contract's own error, and nothing is sent.
  const sendResult = await registerStudents(examFor(signer), session.sessionId, students, {
    onProgress: (p) => onProgress?.({ phase: p.phase, batch: p }),
  });

  // The roster, not the receipts, decides who is registered: a
  // transaction reported "unknown" may well have landed.
  onProgress?.({ phase: "preparing", note: "Confirming what landed..." });
  let registered: boolean[];
  try {
    const after = await lookupRegistrationsByRoll(session.sessionId, pending.map((c) => c.rollNumber));
    registered = after.map((r) => r.registered);
  } catch (err) {
    // The read-back failed; fall back to what the receipts say, which
    // can only under-report.
    console.warn(`could not re-read the roster after registering: ${describeError(err)}`);
    registered = sendResult.itemStatus.map((s) => s === "landed");
  }
  const landed = pending.filter((_, i) => registered[i]);
  const missed = pending.filter((_, i) => !registered[i]);

  const codes: IssuedExamCode[] = landed.map((c) => ({ rollNumber: c.rollNumber, code: codeByRoll.get(c.rollNumber)! }));
  const txHashByRoll = new Map<number, string>();
  pending.forEach((c, i) => {
    const txHash = sendResult.txHashForItem[i];
    if (txHash && registered[i]) txHashByRoll.set(c.rollNumber, txHash);
  });

  return { alreadyRegistered, landed, missed, sendResult, codes, fundedWeiPerStudent: fundPerStudent, txHashByRoll };
}
