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
 * submit_answer + 1 submit_test, 0.000005 SOL each, if a student never uses
 * TakeTest.tsx's batched "Save all") -- about 0.0096 SOL -- with ~30%
 * headroom so a typical smaller/batched session leaves something behind
 * rather than needing a second top-up mid-exam. Whatever's left over is
 * swept back once the student submits (see studentIdentity.ts's
 * sweepUnusedFunds).
 */
export const STUDENT_FUND_LAMPORTS = Math.round(0.0125 * LAMPORTS_PER_SOL);

/** Below this, `ensureStudentFunded`'s dev-only top-up kicks in -- see studentIdentity.ts. */
export const STUDENT_ALREADY_FUNDED_THRESHOLD = Math.round(0.008 * LAMPORTS_PER_SOL);
