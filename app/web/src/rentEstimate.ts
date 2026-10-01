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
