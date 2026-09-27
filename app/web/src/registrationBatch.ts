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
import { deriveStudentKeypair, listRegistrations, lookupRegistrationsByCnic, MAX_STUDENT_NAME_LEN, toHex } from "./rollNumber";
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
  cnicHash: Uint8Array;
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
  alreadyRegistered: (RegistrationCandidate & { rollNumber: number | null })[];
  landed: (RegistrationCandidate & { rollNumber: number | null })[];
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
 * missing (see `lookupRegistrationsByCnic`'s own doc comment for why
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
  const seenHashes = new Set<string>();
  const deduped = candidates.filter((c) => {
    const hex = toHex(c.cnicHash);
    if (seenHashes.has(hex)) return false;
    seenHashes.add(hex);
    return true;
  });

  const program: Program<Decexam> = programFor(anchorWallet);

  // --- Reconcile against the chain BEFORE building anything. ---
  // registerStudent creates a CnicMarker PDA with `init`, so re-registering
  // someone fails the entire transaction they're batched into, taking ~5
  // innocent students down with it. Skipping anyone already on-chain is
  // what makes calling this twice safe, and is the only thing that breaks
  // the retry cascade a wrongly-reported failure used to cause.
  onProgress?.({
    phase: "preparing",
    note: `Checking which of ${deduped.length} students are already registered...`,
  });
  const existing = await lookupRegistrationsByCnic(
    sessionPda,
    deduped.map((c) => c.cnicHash)
  );
  const pending = deduped.filter((_, i) => !existing[i].registered);
  const alreadyRegistered = deduped
    .map((c, i) => ({ ...c, rollNumber: existing[i].rollNumber }))
    .filter((_, i) => existing[i].registered);

  if (pending.length === 0) {
    return { alreadyRegistered, landed: [], missed: [], sendResult: null };
  }

  // Roll numbers come from a *fresh* roster read, not a polled/cached one --
  // a stale read there is exactly how two concurrent calls could hand out
  // the same starting roll number.
  onProgress?.({ phase: "preparing", note: "Reading the current roster for the next roll number..." });
  const freshRoster = await listRegistrations(sessionPda);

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

  const startRoll = freshRoster.length > 0 ? Math.max(...freshRoster.map((r) => r.rollNumber)) + 1 : 1;
  onPending?.(pending);

  // Registering also funds each student's derived exam keypair directly
  // from this connected wallet, in the SAME instruction (register_student's
  // fund_lamports arg + candidate account -- folded in on-chain rather than
  // sent as a second, separate transfer instruction, so a batch fits twice
  // as many students per transaction). This is the only funding path --
  // there's no self-registration and no shared treasury/relay fallback.
  onProgress?.({ phase: "preparing", note: `Preparing ${pending.length} registrations...` });
  const instructions = await Promise.all(
    pending.map(async (c, i) => {
      const rollNumber = startRoll + i;
      const { publicKey: studentPubkey } = await deriveStudentKeypair(sessionPda, rollNumber);
      return program.methods
        .registerStudent(rollNumber, c.name, Array.from(c.cnicHash), new anchor.BN(STUDENT_FUND_LAMPORTS))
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
  const after = await lookupRegistrationsByCnic(
    sessionPda,
    pending.map((c) => c.cnicHash)
  );
  const landed = pending
    .map((c, i) => ({ ...c, rollNumber: after[i].rollNumber ?? startRoll + i, ok: after[i].registered }))
    .filter((c) => c.ok)
    .map(({ ok: _ok, ...c }) => c);
  const missed = pending.filter((_, i) => !after[i].registered);

  return { alreadyRegistered, landed, missed, sendResult };
}
