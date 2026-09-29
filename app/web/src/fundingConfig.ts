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
 * is 0.00900048 SOL rent. Fees on top of that are now a rounding error: a
 * whole paper is one submit_answers instruction, so a candidate spends a
 * handful of transactions across an exam rather than 121.
 *
 * ## Why this is still 0.06 SOL, and what it should become
 *
 * The number was dominated by something other than fees. sendBatch
 * (solana.ts) signs a batch bigger than DURABLE_NONCE_CHUNK_THRESHOLD=8
 * chunks against durable nonce accounts rather than a plain blockhash, and
 * ensureNoncePool provisions those in blocks of NONCE_POOL_BLOCK=32. The
 * answer flush used to hit that: it passed no batchSize, taking the
 * default of 10 instructions per transaction, so a 120-answer paper became
 * 12 chunks and the student's own wallet had to front ~0.0338 SOL of
 * nonce-account rent (32 accounts x ~0.00106 SOL) -- confirmed live, a
 * 100-question submission failed with exactly this shortfall. Unlike the
 * CandidateSubmission rent that dwarfs it now, that deposit is not
 * recoverable here: sweepUnusedFunds only sweeps the student wallet's own
 * balance and never withdraws from nonce accounts it created.
 *
 * That no longer happens. The flush passes ANSWER_FLUSH_BATCH_SIZE and the
 * paper is one instruction, so the chunk count stays far below 8 --
 * measured at 1 chunk at cap 1, and still under the threshold at the
 * MAX_ANSWER_BYTES ceiling. Which leaves the honest budget at roughly
 * 0.00902 SOL (rent + fees), not 0.0434.
 *
 * It is deliberately NOT lowered yet. The failure mode is silent and
 * nasty (see assertCanAfford's note in rentEstimate.ts): an underfunded
 * payer's transaction is accepted by the RPC and then simply never
 * processed, which looks identical to an expiry, and ensureStudentFunded
 * is localnet-only so there is no production top-up to recover with. The
 * saving is the creator's, not the student's -- 150 students is 9 SOL at
 * this value against ~2.25 at 0.015 -- so it is worth taking, but only
 * once a real exam has been run on the new path and the nonce-pool line
 * item is confirmed gone from a student's actual spend. Until then the
 * excess is swept back on submit anyway (studentIdentity.ts's
 * sweepUnusedFunds).
 */
export const STUDENT_FUND_LAMPORTS = Math.round(0.06 * LAMPORTS_PER_SOL);

/** Below this, `ensureStudentFunded`'s dev-only top-up kicks in -- see studentIdentity.ts. */
export const STUDENT_ALREADY_FUNDED_THRESHOLD = Math.round(0.008 * LAMPORTS_PER_SOL);
