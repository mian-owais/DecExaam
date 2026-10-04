/**
 * Pure TS port of the Rust rent-exemption math in
 * programs/decexam/src/state.rs (`TestSession::space_for`/
 * `CandidateSubmission::space_for`), so a cost estimate can be shown
 * before anything is paid for.
 *
 * Solana's rent-exemption formula is
 * `(bytes + account_overhead) * lamports_per_byte_year * exemption_years`.
 *
 * The rate is NOT a constant of this program -- it is a cluster
 * parameter, and it has moved. This file hardcoded 3,480 lamports per
 * byte-year with a comment claiming it "hasn't changed in years", and by
 * 2026-10-01 both devnet and mainnet-beta were charging 2,540, which made
 * every estimate 37% too high. Nothing in the Rust could have caught
 * that, because the rate appears nowhere in the program.
 *
 * So the values below are a starting point, not the truth:
 * `refreshRentParams` asks the chain and corrects them. The defaults are
 * what the chain answered on 2026-10-01, so an estimate is right even if
 * that call never lands.
 */

/** Verified against getMinimumBalanceForRentExemption, devnet + mainnet-beta, 2026-10-01. */
const DEFAULT_LAMPORTS_PER_BYTE_YEAR = 2540;
const EXEMPTION_THRESHOLD_YEARS = 2;
const DEFAULT_ACCOUNT_OVERHEAD = 128;
const LAMPORTS_PER_SOL = 1_000_000_000;

export type RentParams = {
  /** Cost of one account byte for the full exemption period. */
  lamportsPerByte: number;
  /** Per-account byte surcharge the cluster adds before charging. */
  accountOverhead: number;
};

const DEFAULT_RENT_PARAMS: RentParams = {
  lamportsPerByte: DEFAULT_LAMPORTS_PER_BYTE_YEAR * EXEMPTION_THRESHOLD_YEARS,
  accountOverhead: DEFAULT_ACCOUNT_OVERHEAD,
};

const RENT_CACHE_KEY = "decexam:rent-params";

/**
 * Rejects a derivation that cannot be a real cluster's rent schedule, so
 * a malformed or hostile RPC answer falls back to the defaults instead of
 * silently repricing every estimate in the app. The bounds are wide on
 * purpose -- this is a sanity gate, not a second opinion on the rate.
 */
function plausible({ lamportsPerByte, accountOverhead }: RentParams): boolean {
  return (
    Number.isInteger(lamportsPerByte) &&
    Number.isInteger(accountOverhead) &&
    lamportsPerByte > 0 &&
    lamportsPerByte <= 1_000_000 &&
    accountOverhead >= 0 &&
    accountOverhead <= 100_000
  );
}

/**
 * Solves the rent formula from two probes, which pins both unknowns
 * exactly rather than assuming one of them:
 *
 *   rent(n) = (n + overhead) * perByte
 *   perByte  = (rent(n) - rent(0)) / n
 *   overhead = rent(0) / perByte
 *
 * Returns null when the pair doesn't describe a straight line through a
 * sane rent schedule.
 */
export function deriveRentParams(rentAtZero: number, rentAtN: number, n: number): RentParams | null {
  if (!Number.isFinite(rentAtZero) || !Number.isFinite(rentAtN) || n <= 0) return null;
  const lamportsPerByte = (rentAtN - rentAtZero) / n;
  if (!Number.isFinite(lamportsPerByte) || lamportsPerByte <= 0) return null;
  const accountOverhead = rentAtZero / lamportsPerByte;
  const params = { lamportsPerByte, accountOverhead };
  return plausible(params) ? params : null;
}

function readCachedParams(): RentParams | null {
  try {
    const raw = sessionStorage.getItem(RENT_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RentParams;
    return plausible(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// Module state, seeded from this tab's cache so a repeat view is already
// correct on its first render rather than flickering once the probe lands.
let active: RentParams = readCachedParams() ?? DEFAULT_RENT_PARAMS;

export function currentRentParams(): RentParams {
  return { ...active };
}

/** Exported for tests; nothing in the app needs to rewind this. */
export function resetRentParams(): void {
  active = DEFAULT_RENT_PARAMS;
}

function rentLamports(dataLen: number): number {
  return (dataLen + active.accountOverhead) * active.lamportsPerByte;
}

const PROBE_BYTES = 1000;

/**
 * Asks the cluster what rent actually costs and corrects the module's
 * figures.
 *
 * Deliberately fire-and-forget and never throws: an estimate from
 * slightly stale constants is worth far more than a cost panel that
 * renders an error. Two `getMinimumBalanceForRentExemption` calls, once
 * per tab -- the relay (`api/rpc.ts`) already allows this method and
 * holds it in its cross-caller cache, so repeat visitors cost the
 * upstream provider nothing.
 */
export async function refreshRentParams({
  rpcUrl,
  fetchImpl = globalThis.fetch,
}: { rpcUrl: string; fetchImpl?: typeof globalThis.fetch }): Promise<RentParams> {
  try {
    const body = [0, PROBE_BYTES].map((bytes, i) => ({
      jsonrpc: "2.0",
      id: i,
      method: "getMinimumBalanceForRentExemption",
      params: [bytes],
    }));
    const res = await fetchImpl(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) return active;

    const payload: unknown = await res.json();
    if (!Array.isArray(payload)) return active;
    const byId = new Map<number, number>();
    for (const entry of payload) {
      const row = entry as { id?: unknown; result?: unknown };
      if (typeof row?.id === "number" && typeof row?.result === "number") byId.set(row.id, row.result);
    }

    const zero = byId.get(0);
    const probe = byId.get(1);
    if (typeof zero !== "number" || typeof probe !== "number") return active;

    const derived = deriveRentParams(zero, probe, PROBE_BYTES);
    if (!derived) return active;

    active = derived;
    try {
      sessionStorage.setItem(RENT_CACHE_KEY, JSON.stringify(derived));
    } catch {
      /* storage unavailable -- the value still applies for this page's lifetime */
    }
    return active;
  } catch {
    return active;
  }
}

const MAX_ACCEPTED_PER_QUESTION = 2; // mirrors state.rs

/* --------------------------------------------------------------------- */
/* Fee-payer floor                                                        */
/* --------------------------------------------------------------------- */

/**
 * The balance a fee payer must still hold *after* a transaction settles.
 *
 * Solana lets an account finish a transaction at exactly zero, or at the
 * rent-exempt minimum for its size -- but not between. A student wallet is
 * a 0-byte System account, so its floor is the rent on 0 bytes: today
 * 128 * 5080 = 650,240 lamports, which is a third of a 120-question
 * submission's rent and more than every fee that student will ever pay.
 *
 * Nothing budgeted for it. `fundingConfig.ts` reasons its way to "roughly
 * 0.00902 SOL (rent + fees)" and stops there; a wallet funded with exactly
 * that cannot pay the last transaction, and an underfunded payer is not
 * rejected -- the RPC accepts it and it is simply never processed, which
 * looks exactly like an expiry. That is the trap any funding cut has to
 * clear first.
 */
export function feePayerFloorLamports(): number {
  return rentLamports(0);
}

/* --------------------------------------------------------------------- */
/* v2 account sizes                                                       */
/* --------------------------------------------------------------------- */

/**
 * `CandidateSubmissionV2::space_for(q)` -- 90 + 3q, verified against
 * Borsh in programs/decexam/tests/v2_account_sizes.rs.
 *
 * Against v1's 85 + q*(8 + cap): answers lose their 4-byte-per-entry
 * length prefix (a flat `Vec<u8>`, one byte per question, 0xFF meaning
 * unanswered), timestamps go from u32 to u16, and three fixed bytes are
 * added -- `layout_version`, `roll_number`, and `rent_payer_kind` so the
 * close refunds whoever actually paid.
 *
 * Those fixed bytes mean v2 is five bytes *larger* than v1 on a
 * zero-question exam and smaller on every real one; the crossover is at
 * the first question.
 */
export function candidateSubmissionV2Size(questionCount: number): number {
  const q = Math.max(0, questionCount);
  return (
    8 + // discriminator
    1 + // layout_version
    32 + // candidate
    32 + // test_session
    4 + // roll_number
    1 + // rent_payer_kind (RentPayerKind discriminant)
    (4 + q) + // answers: Vec<u8>, 0xFF = unanswered
    (4 + 2 * q) + // timestamps: Vec<u16>, seconds since start_time
    1 + // locked
    1 + // score (u8; question_count <= 120)
    1 + // scored
    1 // bump
  );
}

/**
 * `TestSessionV2::space_for(...)`. Permanent -- a v2 session is never
 * closable after unlock, because it is the proof the certificates verify
 * against. It is also the only account in the design that stays, which is
 * why the fields it gained (a results root, a count, a published-at) are
 * worth far more than the bytes they cost.
 *
 * Against v1: the answer key flattens to `Vec<u8>`, `approvals` becomes a
 * bitmap (MAX_SIGNERS is 5), and the dead `reveal_approvals` and
 * `answer_byte_cap` are gone.
 */
export function testSessionV2Size({
  numSigners,
  questionCount,
  nameLen,
  uriLen = 72,
}: {
  numSigners: number;
  questionCount: number;
  nameLen: number;
  uriLen?: number;
}): number {
  const s = Math.max(0, numSigners);
  const q = Math.max(0, questionCount);
  return (
    8 + // discriminator
    1 + // layout_version
    32 + // authority
    32 + // rent_payer -- who gets every close refund
    (4 + nameLen) +
    (4 + s * 32) + // signers
    1 + // threshold
    1 + // approval_bitmap (was a 4 + 32*signers Vec)
    8 + // start_time
    1 + // is_unlocked
    1 + // question_count
    8 + // duration_seconds
    32 + // questions_content_hash
    (4 + uriLen) +
    32 + // content_key_commitment
    32 + // questions_decryption_key
    1 + // content_key_revealed
    32 + // answer_key_commitment
    (4 + q) + // revealed_answer_key: flat Vec<u8>
    1 + // key_revealed
    32 + // salt
    1 + // status
    4 + // dispute_window_seconds
    2 + // submissions_count
    2 + // results_count
    32 + // results_root
    8 + // results_published_at
    1 // bump
  );
}

/* --------------------------------------------------------------------- */
/* Student wallet funding                                                 */
/* --------------------------------------------------------------------- */

/**
 * Mirrors TakeTest.tsx's autosave cadence -- the flush count is what a
 * student's fee budget is actually made of.
 */
const AUTOSAVE_DIRTY_THRESHOLD = 10;
const AUTOSAVE_INTERVAL_SECONDS = 120;

/**
 * Transactions beyond the autosave flushes: submit_test, the sweep, and
 * one spare for a retry.
 */
const STUDENT_EXTRA_TRANSACTIONS = 3;

const BASE_SIGNATURE_FEE_LAMPORTS = 5000;

/**
 * Compute units a student transaction is allowed, and the most it may pay
 * per unit.
 *
 * Today a student has no ceiling of their own: `resolvePriorityPrice`
 * clamps to the global PRIORITY_CEILING of 1,000,000 microLamports/CU,
 * which is 100x their floor. A budget computed against that is either
 * absurd or meaningless, so a funding formula needs a student-specific
 * ceiling and an explicit unit limit to multiply it by -- otherwise the
 * honest answer to "how much does a student need" is unbounded.
 */
export const STUDENT_CU_LIMIT = 200_000;
export const PRIORITY_CEILING_STUDENT = 50_000;

export type StudentFundingInput = {
  /** 1 while v1 sessions exist: the student still pays submission rent. */
  layoutVersion: 1 | 2;
  questionCount: number;
  durationSeconds: number;
  /** v1 only; v2 answers are always one byte. */
  answerByteCap?: number;
  /**
   * Multiplier over the computed fee budget.
   *
   * 3x, not 2x, and the difference is measured rather than chosen. On the
   * 50-question devnet exam audited on 2026-10-04 the busiest student sent
   * 56 transactions where the flush model below predicts 38 -- the model
   * undercounts by about 1.5x, because the autosave interval keeps firing
   * on a paper someone is still thinking about. At 2x the v1 proposal came
   * out at 1.17x the worst observed requirement and `evaluateFundingGate`
   * refused it. At 3x both layouts clear the 1.25x bar.
   *
   * The multiplier is covering model error, not buying luck: re-run
   * scripts/auditStudentSpend.ts after any change to the autosave cadence.
   */
  safetyMultiplier?: number;
};

export type StudentFundingEstimate = {
  floorLamports: number;
  rentLamports: number;
  feeLamports: number;
  totalLamports: number;
  totalSol: number;
  /** How many transactions the fee budget assumes. */
  transactions: number;
};

/**
 * What one student's derived wallet actually needs, instead of the flat
 * 0.06 SOL `fundingConfig.ts` hands out today.
 *
 * Three parts, and the first is the one that was missing: the wallet has
 * to still hold `feePayerFloorLamports()` when it is done, or its last
 * transaction is accepted and silently never processed. Then the rent it
 * must pay (v1 only -- in v2 the sponsor pre-creates the submission at
 * registration, so the student pays fees and nothing else). Then the fees
 * themselves, priced at the student ceiling rather than the global one.
 *
 * Deliberately returns the parts, not just a total: the audit in
 * `fundingAudit.ts` compares each against what real exams actually spent,
 * and a number nobody can decompose is a number nobody will trust enough
 * to lower.
 */
export function studentFundingLamports({
  layoutVersion,
  questionCount,
  durationSeconds,
  answerByteCap = 1,
  safetyMultiplier = 3,
}: StudentFundingInput): StudentFundingEstimate {
  const q = Math.max(0, questionCount);
  const duration = Math.max(0, durationSeconds);

  // The threshold fires once per 10 dirty answers; the interval is the
  // safety net on a slow paper. A student can hit both, so they add.
  const thresholdFlushes = Math.ceil(q / AUTOSAVE_DIRTY_THRESHOLD);
  const intervalFlushes = Math.ceil(duration / AUTOSAVE_INTERVAL_SECONDS);
  const flushes = Math.min(q, thresholdFlushes + intervalFlushes);
  const transactions = flushes + STUDENT_EXTRA_TRANSACTIONS;

  const perTransaction =
    BASE_SIGNATURE_FEE_LAMPORTS +
    Math.ceil((STUDENT_CU_LIMIT * PRIORITY_CEILING_STUDENT) / 1_000_000);
  const feeLamports = Math.ceil(safetyMultiplier * transactions * perTransaction);

  const rent =
    layoutVersion === 1
      ? rentLamports(candidateSubmissionSize(q, Math.max(1, answerByteCap)))
      : 0;

  const floor = feePayerFloorLamports();
  const totalLamports = floor + rent + feeLamports;

  return {
    floorLamports: floor,
    rentLamports: rent,
    feeLamports,
    totalLamports,
    totalSol: totalLamports / LAMPORTS_PER_SOL,
    transactions,
  };
}

export type RegistrationCostEstimate = {
  fundingLamports: number;
  rentLamports: number;
  feeLamports: number;
  /** funding + rent + fees; what the wallet must actually hold. */
  totalLamports: number;
  totalSol: number;
};

/**
 * Exact up-front cost of registering a specific set of students, used to
 * refuse an unaffordable batch *before* asking the wallet to sign anything.
 *
 * This matters more than it sounds: a transaction whose fee payer can't
 * cover it is accepted by the RPC and then simply never processed, so it
 * looks identical to the expiry/drop failures -- minutes of silence ending
 * in "block height exceeded", with no hint that the real problem was a
 * balance. Registering 150 students needs ~2.3 SOL, which is easy to be
 * short of on devnet without realising.
 *
 * Mirrors `StudentRegistration::space_for(name_len)` from
 * programs/decexam/src/state.rs, per student, at their real name lengths.
 */
export function estimateRegistrationCost(
  nameLengths: number[],
  fundLamportsPerStudent: number,
  transactionCount: number,
  priorityLamportsPerTransaction = 0
): RegistrationCostEstimate {
  const fundingLamports = fundLamportsPerStudent * nameLengths.length;
  const rent = nameLengths.reduce(
    (sum, nameLen) =>
      sum +
      // StudentRegistration::space_for(name_len)
      rentLamports(8 + 32 + 4 + (4 + nameLen) + 1),
    0
  );
  const feeLamports = transactionCount * (5000 + priorityLamportsPerTransaction);
  const totalLamports = fundingLamports + rent + feeLamports;
  return {
    fundingLamports,
    rentLamports: rent,
    feeLamports,
    totalLamports,
    totalSol: totalLamports / LAMPORTS_PER_SOL,
  };
}

function testSessionSize(numSigners: number, questionCount: number, answerByteCap: number, nameLen: number, uriLen: number): number {
  const answerKeyEntrySize = 4 + MAX_ACCEPTED_PER_QUESTION * (4 + answerByteCap);
  return (
    8 + // discriminator
    32 + // authority
    (4 + nameLen) +
    (4 + numSigners * 32) + // signers
    1 + // threshold
    (4 + numSigners * 32) + // approvals
    8 + // start_time
    1 + // is_unlocked
    1 + // question_count
    8 + // duration_seconds
    32 + // questions_content_hash
    (4 + uriLen) + // questions_uri
    32 + // content_key_commitment
    32 + // questions_decryption_key
    1 + // content_key_revealed
    32 + // answer_key_commitment
    (4 + questionCount * answerKeyEntrySize) + // revealed_answer_key
    1 + // key_revealed
    (4 + numSigners * 32) + // reveal_approvals
    32 + // salt
    1 + // status
    1 + // answer_byte_cap
    1 // bump
  );
}

/**
 * v1's `CandidateSubmission::space_for`. Exported as `candidateSubmissionSizeV1`
 * below so the funding audit can price the rent a v1 student paid out of
 * their own wallet and a v2 student never will.
 */
function candidateSubmissionSize(questionCount: number, answerByteCap: number): number {
  return (
    8 + // discriminator
    32 + // candidate
    32 + // test_session
    (4 + questionCount * (4 + answerByteCap)) + // answers
    (4 + questionCount * 4) + // timestamps (u32)
    1 + // locked
    2 + // score
    1 + // scored
    1 // bump
  );
}

export type SessionCostEstimate = {
  /** Everything the creator pays: refundable + permanent. */
  creatorSol: number;
  /**
   * The part the creator can get back. TestSession has `close_session`
   * and StudentRegistration has `remove_student`, both `close =
   * authority`.
   */
  creatorRefundableSol: number;
  /**
   * The part that is gone for good -- certificate rent. No instruction
   * closes a Certificate: `close_session` says in as many words that it
   * orphans them rather than cascading. Split out because a caller that
   * shows a "refundable" total was quietly counting this in it.
   */
  creatorPermanentSol: number;
  perStudentSol: number;
};

/**
 * On-chain rent for a session at a given registered-student count,
 * split by whether the creator can ever get it back.
 *
 * Excludes transaction fees (base 5,000 lamports/signature -- negligible
 * next to rent). Registration rent assumes a ~20-byte average name; the
 * exact figure for a known roster is `estimateRegistrationCost`.
 */
export function estimateSessionCost({
  numSigners,
  questionCount,
  answerByteCap,
  nameLen,
  uriLen = 72,
  registeredStudents = 0,
}: {
  numSigners: number;
  questionCount: number;
  answerByteCap: number;
  nameLen: number;
  uriLen?: number;
  registeredStudents?: number;
}): SessionCostEstimate {
  const safeSigners = Math.max(0, numSigners);
  const safeQuestions = Math.max(0, questionCount);
  const safeCap = Math.max(1, answerByteCap);

  const sessionLamports = rentLamports(testSessionSize(safeSigners, safeQuestions, safeCap, nameLen, uriLen));
  // StudentRegistration, one per registered student, creator-paid. The
  // paired CnicMarker this used to price alongside it no longer exists.
  const registrationLamports = rentLamports(8 + 32 + 4 + (4 + 20) + 1); // ~20-byte average name
  const certificateLamports = rentLamports(8 + 32 + 32 + 2 + 1 + 8 + 1);
  const submissionLamports = rentLamports(candidateSubmissionSize(safeQuestions, safeCap));

  const refundableLamports = sessionLamports + registeredStudents * registrationLamports;
  const permanentLamports = registeredStudents * certificateLamports;

  return {
    creatorSol: (refundableLamports + permanentLamports) / LAMPORTS_PER_SOL,
    creatorRefundableSol: refundableLamports / LAMPORTS_PER_SOL,
    creatorPermanentSol: permanentLamports / LAMPORTS_PER_SOL,
    perStudentSol: submissionLamports / LAMPORTS_PER_SOL,
  };
}

/** v1 submission size, for tools that must price what a v1 student paid. */
export const candidateSubmissionSizeV1 = candidateSubmissionSize;
