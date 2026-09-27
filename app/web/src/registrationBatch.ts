import * as anchor from "@coral-xyz/anchor";
import type { Program } from "@coral-xyz/anchor";
import type { PublicKey } from "@solana/web3.js";
import type { Decexam } from "./idl/decexam";
import {
  connection,
  describeError,
  programFor,
  sendBatch,
  simulateChunk,
  type BatchProgress,
  type BatchSendResult,
  type SigningWallet,
} from "./solana";
import { deriveStudentKeypair, listRegistrations, lookupRegistrationsByRoll, MAX_STUDENT_NAME_LEN, toHex } from "./rollNumber";
import { STUDENT_FUND_LAMPORTS } from "./fundingConfig";
import { fetchTestUsage } from "./creatorApi";
import { estimateRegistrationCost } from "./rentEstimate";

/**
 * Shared by RegisterStudents.tsx's manual/CSV entry AND
 * CopyFromPreviousTestPanel.tsx's "copy from another test" flow --
 * extracted from what used to be RegisterStudents.tsx's own
 * handleRegister, which mixed this generic core together with
 * plaintext-CNIC-only bookkeeping (cnicStore.ts caching,
 * pendingBatchStore.ts crash-resume) that only the manual/CSV path can
 * do, since only it ever has a plaintext CNIC to begin with. A copied
 * student arrives already hashed (StudentRegistrationAccount.cnicHash,
 * read straight off another session's on-chain roster -- see
 * CopyFromPreviousTestPanel's own doc comment for why that's sufficient
 * on its own, with no plaintext CNIC needed at all), so this core never
 * touches a plaintext CNIC or cnicStore.ts.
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
  /** Already registered before this batch ran, so untouched -- best-effort roll number, same "may be null" contract as CnicRegistrationLookup. */
  alreadyRegistered: (RegistrationCandidate & { rollNumber: number })[];
  landed: (RegistrationCandidate & { rollNumber: number })[];
  missed: RegistrationCandidate[];
  /** Null when every candidate was already registered -- sendBatch never ran, so there's nothing to report. */
  sendResult: BatchSendResult | null;
};

/**
 * Refuses a batch the wallet can't pay for, naming the shortfall and how
 * many students *are* affordable. Without this an underfunded batch is
 * indistinguishable from a network failure: the transactions are
 * accepted by the RPC, never processed by a validator, and surface
 * minutes later as a generic timeout.
 *
 * Only ever needed `entries.length` and each `name.length` -- narrowed
 * from RegisterStudents.tsx's original `entries: StudentEntry[]` (which
 * also carried a `cnic` field this never read) so it works for both a
 * plaintext manual entry and an already-hashed copied one.
 */
async function assertCanAfford(payer: PublicKey, entries: { name: string }[]): Promise<void> {
  const txCount = Math.ceil(entries.length / STUDENTS_PER_TX_ESTIMATE);
  const cost = estimateRegistrationCost(
    entries.map((s) => s.name.length),
    STUDENT_FUND_LAMPORTS,
    txCount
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
 * MAX_STUDENT_NAME_LEN) and dedupes by cnicHash even though every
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
   * (only it has a plaintext CNIC worth saving); the copy-from-another-
   * -test caller passes nothing, since re-doing that selection is itself
   * a full, idempotent resume path -- see CopyFromPreviousTestPanel's own
   * doc comment.
   */
  onPending?: (pending: RegistrationCandidate[]) => void
): Promise<RegistrationBatchOutcome> {
  for (const c of candidates) {
    if (!c.name.trim()) throw new Error("a selected student is missing a name");
    if (c.name.length > MAX_STUDENT_NAME_LEN) {
      throw new Error(`"${c.name}" exceeds ${MAX_STUDENT_NAME_LEN} characters`);
    }
  }
  const program: Program<Decexam> = programFor(anchorWallet);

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
    return { alreadyRegistered, landed: [], missed: [], sendResult: null };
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

  // Registering also funds each student's derived exam keypair directly
  // from this connected wallet, in the SAME instruction (register_student's
  // fund_lamports arg + candidate account -- folded in on-chain rather than
  // sent as a second, separate transfer instruction, so a batch fits twice
  // as many students per transaction). This is the only funding path --
  // there's no self-registration and no shared treasury/relay fallback.
  onProgress?.({ phase: "preparing", note: `Preparing ${pending.length} registrations...` });
  const instructions = await Promise.all(
    pending.map(async (c) => {
      const rollNumber = c.rollNumber;
      const { publicKey: studentPubkey } = await deriveStudentKeypair(sessionPda, rollNumber);
      return program.methods
        .registerStudent(rollNumber, c.name, new anchor.BN(STUDENT_FUND_LAMPORTS))
        .accounts({ testSession: sessionPda, candidate: studentPubkey })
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
  await assertCanAfford(anchorWallet.publicKey, pending);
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
  // still have made it; re-reading CnicMarker is authoritative.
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

  return { alreadyRegistered, landed, missed, sendResult };
}
