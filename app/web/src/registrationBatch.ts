import * as anchor from "@coral-xyz/anchor";
import type { Program } from "@coral-xyz/anchor";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import type { Decexam } from "./idl/decexam";
import {
  connection,
  describeError,
  programFor,
  sendBatch,
  simulateChunk,
  submissionPda,
  type BatchProgress,
  type BatchSendResult,
  type SigningWallet,
} from "./solana";
import { requireSession } from "./accountDecode";
import { generateExamCode } from "./examCode";
import { deriveStudentKeypair } from "./studentKeypair";
import { fetchExamCodes, storeExamCodes, type IssuedExamCode } from "./testListingApi";
import {
  listRegistrations,
  lookupRegistrationsByRoll,
  MAX_STUDENT_NAME_LEN,
  rosterPda,
  toHex,
} from "./rollNumber";
import { studentFundLamportsFor } from "./fundingConfig";
import { fetchTestUsage } from "./creatorApi";
import { candidateSubmissionSize, estimateRegistrationCost } from "./rentEstimate";

/**
 * Shared by RegisterStudents.tsx's manual/CSV entry AND
 * CopyFromPreviousTestPanel.tsx's "copy from another test" flow --
 * extracted from what used to be RegisterStudents.tsx's own
 * handleRegister, which mixed this generic core together with
 * bookkeeping (pendingBatchStore.ts crash-resume) that only the
 * manual/CSV path can do.
 *
 * A candidate is `(name, rollNumber)` and nothing else. Earlier versions
 * of this comment described a plaintext government ID flowing through
 * here, a `cnicStore.ts` cache and a `cnicHash` on the registration
 * account: all three are gone -- the roll number replaced the ID hash,
 * and no on-chain account has held one since.
 */
export type RegistrationCandidate = {
  name: string;
  /**
   * The on-chain roll number to register this candidate under.
   *
   * Supplied when the caller has one in mind (a numeric roll typed or
   * imported by the teacher), omitted to have the next free one assigned.
   * Supplying it is what makes a retry idempotent: the roll number is the
   * registration PDA's seed, so "already registered" is answerable before
   * sending. Auto-assigned rolls cannot offer that -- a retry would pick
   * fresh numbers and register everyone twice -- so callers that care
   * about resumability should pass one.
   */
  rollNumber?: number;
  /**
   * A creator-chosen display roll number (rollLabels.ts), carried through
   * untouched -- this core never reads it, only ever spreads `{...c, ...}`
   * when building `alreadyRegistered`/`landed`, so it survives the whole
   * pipeline for the caller to persist once the real on-chain roll number
   * is known.
   */
  label?: string;
};

/**
 * Roughly how many registerStudent instructions fit in one 1232-byte
 * transaction -- each creates three brand-new accounts, so the
 * account-keys table, not the instruction count, is the binding
 * constraint. Used only to *preview* the transaction count and fee
 * before anything is built; the real count comes from the packer inside
 * sendBatch.
 */
export const STUDENTS_PER_TX_ESTIMATE = 4;

/** What a Register button's progress area should show -- fed straight into RegisterStudents.tsx's existing BatchProgressPanel. */
export type RegisterProgress = { phase: string; note?: string; batch?: BatchProgress };

export type RegistrationBatchOutcome = {
  /** Already registered before this batch ran, so untouched -- best-effort roll number, same "may be null" contract as RollRegistrationLookup. */
  alreadyRegistered: (RegistrationCandidate & { rollNumber: number })[];
  landed: (RegistrationCandidate & { rollNumber: number })[];
  missed: RegistrationCandidate[];
  /** Null when every candidate was already registered -- sendBatch never ran, so there's nothing to report. */
  sendResult: BatchSendResult | null;
  /**
   * Exam codes for the students that landed, for printing slips.
   *
   * Empty for a v1 session (no code exists) and for students who were
   * already registered before this call -- their codes are on the server
   * and can be reprinted with `fetchExamCodes`, which is the same path a
   * lost slip takes.
   */
  codes: IssuedExamCode[];
  /**
   * Lamports each student's wallet was actually funded with.
   *
   * Reported by the batch rather than recomputed by callers from a
   * constant: v1 and v2 fund very differently (0.06 SOL against ~0.001-0.006),
   * and a caller multiplying the flat v1 figure would log a total several
   * times too high for a v2 exam.
   */
  fundedLamportsPerStudent: number;
  /**
   * The signature of the transaction that registered each roll, for callers
   * that record it (the self-service approval flow writes it to Postgres as
   * an audit trail). Only rolls whose transaction is known appear: one the
   * send layer reported as `unknown` may still have landed, and is then in
   * `landed` with no entry here -- the chain, not the send layer, decides
   * who landed.
   *
   * Keyed by roll number rather than exposed as `sendResult.signatureForItem`
   * because that array is indexed by the batch's *pending* order, which the
   * caller cannot see: already-registered students are filtered out before
   * sending, so its indexes do not line up with the candidates passed in.
   */
  signatureByRoll: Map<number, string>;
};

/**
 * What `runRegistrationBatch` needs to know about the session it is
 * registering into. Read from the account itself rather than passed by
 * callers, so no caller can hand it a layout that disagrees with the chain.
 */
type RegistrationTarget = {
  rentPayer: PublicKey;
  questionCount: number;
  durationSeconds: number;
};

async function readRegistrationTarget(sessionPda: PublicKey): Promise<RegistrationTarget> {
  const info = await connection.getAccountInfo(sessionPda);
  if (!info) throw new Error("this test does not exist on-chain");
  const session = requireSession(info.data);
  return {
    rentPayer: session.rentPayer as PublicKey,
    questionCount: session.questionCount as number,
    durationSeconds: Number(session.durationSeconds),
  };
}

/**
 * Refuses a batch the wallet can't pay for, naming the shortfall and how
 * many students *are* affordable. Without this an underfunded batch is
 * indistinguishable from a network failure: the transactions are
 * accepted by the RPC, never processed by a validator, and surface
 * minutes later as a generic timeout.
 *
 * Only ever needed `entries.length` and each `name.length` -- narrowed
 * from RegisterStudents.tsx's original `entries: StudentEntry[]` (which
 * also carried an ID field this never read) so it works for both a
 * plaintext manual entry and an already-hashed copied one.
 */
async function assertCanAfford(
  payer: PublicKey,
  entries: { name: string }[],
  fundPerStudent: number,
  /** v2 creates the submission at registration, so the payer pays its rent too. */
  submissionBytes = 0
): Promise<void> {
  const txCount = Math.ceil(entries.length / STUDENTS_PER_TX_ESTIMATE);
  const cost = estimateRegistrationCost(
    entries.map((s) => s.name.length),
    fundPerStudent,
    txCount,
    0,
    submissionBytes
  );
  const balance = await connection.getBalance(payer);
  if (balance >= cost.totalLamports) return;

  const perStudent = cost.totalLamports / entries.length;
  const affordable = Math.max(0, Math.floor(balance / perStudent));
  throw new Error(
    `this batch needs about ${cost.totalSol.toFixed(3)} SOL ` +
      `(${(cost.fundingLamports / 1e9).toFixed(3)} to fund student wallets, ` +
      `${(cost.rentLamports / 1e9).toFixed(3)} account rent, plus fees), but the wallet holds ` +
      `${(balance / 1e9).toFixed(3)} SOL. Fund it with about ` +
      `${((cost.totalLamports - balance) / 1e9).toFixed(3)} more SOL, or register about ${affordable} ` +
      `student(s) at a time. Nothing was registered.`
  );
}

/**
 * Registers `candidates` into `sessionPda` -- reconcile against the
 * chain, allocate roll numbers, build+simulate+send `registerStudent`
 * instructions in as few wallet approvals as Solana's size limit allows,
 * then reconcile again against what actually landed. Idempotent: calling
 * it twice with the same candidates only ever registers the ones still
 * missing (see `lookupRegistrationsByRoll`'s own doc comment for why
 * this makes retrying safe).
 *
 * Deliberately validates name shape (non-empty, under
 * MAX_STUDENT_NAME_LEN) and dedupes by roll number even though every
 * current caller has already checked its own input -- a copied
 * candidate arrives from another session's on-chain data rather than a
 * live form, so it's checked here too rather than trusted blindly.
 */
export async function runRegistrationBatch(
  anchorWallet: SigningWallet,
  sessionPda: PublicKey,
  candidates: RegistrationCandidate[],
  onProgress?: (p: RegisterProgress | null) => void,
  /**
   * Fires once, right after reconciliation, with exactly the candidates
   * about to be sent -- i.e. after already-registered ones are filtered
   * out, but before the wallet is asked to sign anything. Manual-entry's
   * caller uses this to snapshot pendingBatchStore.ts for crash-resume
   * (only it has form input worth saving); the copy-from-another-
   * -test caller passes nothing, since re-doing that selection is itself
   * a full, idempotent resume path -- see CopyFromPreviousTestPanel's own
   * doc comment.
   */
  onPending?: (pending: RegistrationCandidate[]) => void,
  /**
   * Establishes the teacher-wallet session cookie, needed to store exam
   * codes server-side. A callback rather than a call because it is a React
   * hook's result (teacherAuth.ts's `useEnsureTeacherSession`), which this
   * plain function cannot invoke itself. Cached for an hour there, so
   * passing it costs no extra wallet prompt in the common case.
   *
   * Optional only so a v1 session, which issues no codes, needs nothing.
   * A v2 session without it fails fast rather than registering students
   * whose codes were never saved.
   */
  ensureTeacherSession?: () => Promise<unknown>
): Promise<RegistrationBatchOutcome> {
  for (const c of candidates) {
    if (!c.name.trim()) throw new Error("a selected student is missing a name");
    if (c.name.length > MAX_STUDENT_NAME_LEN) {
      throw new Error(`"${c.name}" exceeds ${MAX_STUDENT_NAME_LEN} characters`);
    }
  }
  const program: Program<Decexam> = programFor(anchorWallet);
  const target = await readRegistrationTarget(sessionPda);

  // register_student_v2 takes `payer` as a signer and requires it to
  // equal the session's recorded rent_payer. On an unsponsored test that
  // is the creator's own wallet; on a sponsored one it is the relayer,
  // which this wallet cannot sign for. Caught here, before any work,
  // rather than as an opaque on-chain constraint failure.
  if (!target.rentPayer.equals(anchorWallet.publicKey)) {
    throw new Error(
      "this test's rent is paid by a different wallet than the one connected, so students " +
        "cannot be registered from here. Connect the wallet that created the test."
    );
  }
  if (!ensureTeacherSession) {
    throw new Error("internal error: registering students needs a teacher session to store exam codes");
  }

  // --- One roster read drives both assignment and reconciliation. ---
  // A *fresh* read, never a polled or cached one: a stale roster is
  // exactly how two concurrent calls hand out the same roll number.
  onProgress?.({ phase: "preparing", note: "Reading the current roster..." });
  const freshRoster = await listRegistrations(sessionPda);
  const taken = new Set(freshRoster.map((r) => r.rollNumber));

  // Assign before filtering, so an explicit roll number keeps its value
  // and auto-assigned ones fill the gaps after the highest taken roll.
  // Note auto-assignment deliberately continues past the maximum rather
  // than reusing freed numbers: a roll number is what a candidate's exam
  // keypair is derived from, so reusing one would hand a new student the
  // previous holder's submission.
  let nextAuto = freshRoster.length > 0 ? Math.max(...freshRoster.map((r) => r.rollNumber)) + 1 : 1;
  const claimed = new Set<number>();
  const assigned = candidates.map((c) => {
    let rollNumber = c.rollNumber;
    if (rollNumber === undefined) {
      while (taken.has(nextAuto) || claimed.has(nextAuto)) nextAuto += 1;
      rollNumber = nextAuto;
    }
    claimed.add(rollNumber);
    return { ...c, rollNumber };
  });

  // Dedupe within the batch by roll number -- two instructions for the
  // same roll would fail the second one's `init` and take the whole
  // transaction with it.
  const seenRolls = new Set<number>();
  const deduped = assigned.filter((c) => {
    if (seenRolls.has(c.rollNumber)) return false;
    seenRolls.add(c.rollNumber);
    return true;
  });

  // Anyone whose roll number is already on-chain is skipped rather than
  // re-sent. `register_student` creates its PDA with `init`, so a repeat
  // fails the entire transaction it is batched into, taking the innocent
  // students alongside it down too -- skipping is what makes calling this
  // twice safe.
  const pending = deduped.filter((c) => !taken.has(c.rollNumber));
  const alreadyRegistered = deduped
    .filter((c) => taken.has(c.rollNumber))
    .map((c) => ({ ...c }));

  if (pending.length === 0) {
    return {
      alreadyRegistered,
      landed: [],
      missed: [],
      sendResult: null,
      codes: [],
      fundedLamportsPerStudent: 0,
      signatureByRoll: new Map(),
    };
  }

  // Free-tier student cap -- client-side only, and deliberately so: this
  // whole flow is pure on-chain registration and the on-chain program
  // itself has no concept of tiers, so there is no real server hook point
  // here at all. This can be bypassed by a sufficiently determined actor
  // calling the program directly, same as every other on-chain-
  // permissionless limitation already accepted elsewhere in this app --
  // it stops the normal UI from letting it happen by accident, nothing
  // more. fetchTestUsage returns null for any test with no recorded tier
  // (paid, or created before this feature shipped) -- null means no cap.
  onProgress?.({ phase: "preparing", note: "Checking the plan's student limit..." });
  // Best-effort by design: a null means "no cap", so a failure here must
  // not stop a registration. `fetchTestUsage` enforces its own timeout for
  // exactly that reason -- without one, an unreachable or cold database
  // could hang this await forever on a value we are willing to do without.
  const usage = await fetchTestUsage(sessionPda.toBase58()).catch(() => null);
  if (usage?.maxStudents != null && freshRoster.length + pending.length > usage.maxStudents) {
    const room = Math.max(0, usage.maxStudents - freshRoster.length);
    throw new Error(
      `this test is on the Free plan, capped at ${usage.maxStudents} students -- ${freshRoster.length} already ` +
        `registered, room for ${room} more. Ask an admin to move this account to the Extended plan to register more.`
    );
  }

  onPending?.(pending);

  // --- v2: persist the exam codes BEFORE anything touches the chain. ---
  //
  // The derived candidate pubkey is an input to register_student_v2, so a
  // code has to exist before the instruction can be built. Saving it first
  // means a crash mid-batch leaves a recoverable code rather than a
  // registered student whose credential is gone -- and a code alone grants
  // nothing until its registration lands.
  //
  // The server's copy is the truth, never the one just generated. Storing
  // is `onConflictDoNothing` (replacing a seat's code would strand its
  // existing registration), so on a retried batch the server still holds
  // the FIRST code for any roll that was attempted before. Deriving from a
  // freshly generated one would register a wallet nobody can reach, and
  // the server would keep returning a code that derives a different one.
  // So: generate, store, read back, derive from what comes back.
  onProgress?.({ phase: "preparing", note: "Saving exam codes..." });
  await ensureTeacherSession();
  const testPda = sessionPda.toBase58();
  await storeExamCodes(
    testPda,
    pending.map((c) => ({ rollNumber: c.rollNumber, code: generateExamCode() }))
  );
  const stored = await fetchExamCodes(testPda);
  const codeByRoll = new Map(stored.items.map((i) => [i.rollNumber, i.code]));
  const unsaved = pending.filter((c) => !codeByRoll.has(c.rollNumber));
  if (unsaved.length > 0) {
    // Stop rather than register. A student registered without a stored
    // code is one nobody can ever sit the exam as.
    throw new Error(
      `could not save exam codes for ${unsaved.length} student(s) -- nothing was registered. ` +
        `Check you are signed in as this test's creator and that it has a listing, then try again.`
    );
  }

  // Registering also funds each student's derived exam keypair directly
  // from this connected wallet, in the SAME instruction (fund_lamports arg
  // + candidate account -- folded in on-chain rather than sent as a second,
  // separate transfer instruction, so a batch fits twice as many students
  // per transaction). This is the only funding path -- there's no
  // self-registration and no shared treasury/relay fallback.
  //
  // The program pre-creates the student's submission at registration, so
  // the student pays fees only; register_student_v2 caps funding at
  // 10,000,000 lamports.
  const fundPerStudent = studentFundLamportsFor({
    questionCount: target.questionCount,
    durationSeconds: target.durationSeconds,
  });

  onProgress?.({ phase: "preparing", note: `Preparing ${pending.length} registrations...` });
  const instructions = await Promise.all(
    pending.map(async (c) => {
      const rollNumber = c.rollNumber;

      const { publicKey: studentPubkey } = await deriveStudentKeypair(
        sessionPda,
        rollNumber,
        codeByRoll.get(rollNumber)!
      );
      return program.methods
        .registerStudentV2(rollNumber, c.name, new anchor.BN(fundPerStudent))
        // accountsPartial, not accounts: `submission` is seeded on the
        // candidate argument, which Anchor cannot always resolve on its
        // own, and `payer` must be passed explicitly (it is a signer,
        // distinct from `authority`, and must equal the session's
        // recorded rent_payer).
        .accountsPartial({
          authority: anchorWallet.publicKey,
          payer: target.rentPayer,
          testSession: sessionPda,
          registration: rosterPda(sessionPda, rollNumber),
          submission: submissionPda(sessionPda, studentPubkey),
          candidate: studentPubkey,
          systemProgram: SystemProgram.programId,
        })
        .instruction();
    })
  );

  // --- Fail fast, before the wallet popup. ---
  // Simulating one representative transaction turns "nothing confirmed for
  // three minutes" into an immediate, specific reason (underfunded payer,
  // registration closed, bad instruction). It proves the instruction shape
  // is valid; it can't prove the *last* chunk succeeds, since the payer
  // drains as the batch runs -- hence the separate affordability check.
  onProgress?.({ phase: "preparing", note: "Checking cost and simulating..." });
  await assertCanAfford(
    anchorWallet.publicKey,
    pending,
    fundPerStudent,
    candidateSubmissionSize(target.questionCount)
  );
  let unitsPerItem: number | undefined;
  try {
    const probe = instructions.slice(0, Math.min(3, instructions.length));
    const { unitsConsumed } = await simulateChunk(probe, anchorWallet.publicKey);
    if (unitsConsumed > 0) unitsPerItem = Math.ceil(unitsConsumed / probe.length);
  } catch (simErr) {
    throw new Error(`this batch would fail on-chain: ${describeError(simErr)}`);
  }

  const sendResult = await sendBatch(anchorWallet, instructions, {
    unitsPerItem,
    onProgress: (p) => onProgress?.({ phase: p.phase, batch: p }),
  });

  // --- The chain, not the send layer, decides who landed. ---
  // A chunk reported `unknown` (we stopped waiting) or even `failed` may
  // still have made it; re-reading the roster PDAs is authoritative.
  onProgress?.({ phase: "preparing", note: "Confirming what landed..." });
  const after = await lookupRegistrationsByRoll(
    sessionPda,
    pending.map((c) => c.rollNumber)
  );
  const landed = pending
    .map((c, i) => ({ ...c, rollNumber: c.rollNumber, ok: after[i].registered }))
    .filter((c) => c.ok)
    .map(({ ok: _ok, ...c }) => c);
  const missed = pending.filter((_, i) => !after[i].registered);

  // Codes only for students that actually landed, in the shape slips want.
  const codes: IssuedExamCode[] = landed
    .filter((c) => codeByRoll.has(c.rollNumber))
    .map((c) => ({ rollNumber: c.rollNumber, code: codeByRoll.get(c.rollNumber)! }));

  const signatureByRoll = new Map<number, string>();
  pending.forEach((c, i) => {
    const signature = sendResult.signatureForItem[i];
    if (signature) signatureByRoll.set(c.rollNumber, signature);
  });

  return { alreadyRegistered, landed, missed, sendResult, codes, fundedLamportsPerStudent: fundPerStudent, signatureByRoll };
}
