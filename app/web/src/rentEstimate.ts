/**
 * Pure TS port of the Rust rent-exemption math in
 * programs/decexam/src/state.rs (`TestSession::space_for`/
 * `CandidateSubmission::space_for`), so the creator sees a live cost
 * estimate while building an exam instead of only finding out after the
 * fact. Solana's rent-exemption formula: `(bytes + ACCOUNT_STORAGE_OVERHEAD)
 * * lamports_per_byte_year * exemption_threshold` -- the default cluster
 * values (128 bytes overhead, 3,480 lamports/byte-year, 2.0 years) haven't
 * changed in years and are what both devnet and mainnet-beta use today.
 */

const LAMPORTS_PER_BYTE_YEAR = 3480;
const EXEMPTION_THRESHOLD_YEARS = 2;
const LAMPORTS_PER_BYTE = LAMPORTS_PER_BYTE_YEAR * EXEMPTION_THRESHOLD_YEARS; // 6,960
const ACCOUNT_OVERHEAD = 128;
const LAMPORTS_PER_SOL = 1_000_000_000;

function rentLamports(dataLen: number): number {
  return (dataLen + ACCOUNT_OVERHEAD) * LAMPORTS_PER_BYTE;
}

const MAX_ACCEPTED_PER_QUESTION = 2; // mirrors state.rs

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
  creatorSol: number;
  perStudentSol: number;
};

/**
 * Rough on-chain rent cost for a session, at a given registered-student
 * count. Doesn't include transaction fees (base 5,000 lamports/signature --
 * negligible next to rent, see the cost breakdown this was built from) or
 * certificate-issuance rent (also creator-paid, tiny and fixed at 84 bytes
 * regardless of question count).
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
  // StudentRegistration (name-length-dependent) + CnicMarker (fixed 45
  // bytes), one pair per registered student, both creator-paid.
  const registrationLamports = rentLamports(8 + 32 + 4 + (4 + 20) + 32 + 1); // ~20-byte average name
  const cnicMarkerLamports = rentLamports(8 + 32 + 4 + 1);
  const certificateLamports = rentLamports(8 + 32 + 32 + 2 + 1 + 8 + 1);
  const submissionLamports = rentLamports(candidateSubmissionSize(safeQuestions, safeCap));

  const creatorLamports =
    sessionLamports + registeredStudents * (registrationLamports + cnicMarkerLamports + certificateLamports);

  return {
    creatorSol: creatorLamports / LAMPORTS_PER_SOL,
    perStudentSol: submissionLamports / LAMPORTS_PER_SOL,
  };
}
