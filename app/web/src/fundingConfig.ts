import { LAMPORTS_PER_SOL } from "@solana/web3.js";

/**
 * How much a newly-registered student's derived keypair (see
 * rollNumber.ts's deriveStudentKeypair) gets funded with -- the creator's
 * own connected wallet funds each student directly, in the same
 * `registerStudent` instruction as their registration (RegisterStudents.tsx).
 * The only funding path: there's no self-registration and no shared
 * treasury/relay fallback anymore.
 *
 * Sized for the worst case this program can ever charge a student today: a
 * CandidateSubmission at MAX_QUESTIONS=120 with answer_byte_cap=1 (only
 * mcq/trueFalse exist as question types now, both always exactly 1 byte --
 * see state.rs's TestSession.answer_byte_cap and questionTypes.ts), which
 * is 0.00900048 SOL rent, plus up to 121 transaction fees (120
 * submit_answer + 1 submit_test, 0.000005 SOL each) -- about 0.0096 SOL.
 *
 * A previous version stopped there and assumed batching (TakeTest.tsx's
 * "Save all", or the final submit's own unsaved-answer flush) could only
 * ever help, since it collapses those 120 fees into ~12. That missed a
 * real cost batching *adds*: sendBatch (solana.ts) signs a batch bigger
 * than DURABLE_NONCE_CHUNK_THRESHOLD=8 chunks against durable nonce
 * accounts instead of a plain blockhash, and ensureNoncePool provisions
 * those in blocks of NONCE_POOL_BLOCK=32 -- so any exam long enough that
 * one flush produces more than 8 chunks (a 100-120 question exam saved or
 * submitted in one shot easily does, at ~10 answers/chunk) makes the
 * student's own wallet front ~0.0338 SOL of nonce-account rent it was
 * never budgeted for (32 accounts x the live rent-exemption minimum for
 * NONCE_ACCOUNT_LENGTH on this cluster, ~0.00106 SOL each) -- confirmed
 * live: a 100-question submission failed with exactly this shortfall.
 * Unlike the CandidateSubmission rent below, this is a cost the *student's
 * own funding* has to front even though it's nominally a refundable
 * Solana rent deposit -- sweepUnusedFunds only ever sweeps the student
 * wallet's own balance, never withdraws from nonce accounts it created,
 * so budget for it as if it's simply spent.
 *
 * 0.0096 (rent + fees) + 0.0338 (worst-case nonce pool) ~= 0.0434, with
 * ~30% headroom so a typical smaller/batched session still leaves
 * something behind rather than needing a second top-up mid-exam. Whatever
 * *is* left over (always true for any exam that never crosses the nonce
 * threshold) is swept back once the student submits (see
 * studentIdentity.ts's sweepUnusedFunds).
 */
export const STUDENT_FUND_LAMPORTS = Math.round(0.06 * LAMPORTS_PER_SOL);

/** Below this, `ensureStudentFunded`'s dev-only top-up kicks in -- see studentIdentity.ts. */
export const STUDENT_ALREADY_FUNDED_THRESHOLD = Math.round(0.008 * LAMPORTS_PER_SOL);
