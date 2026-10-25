import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { studentFundingLamports } from "./rentEstimate";

/**
 * How much a newly-registered student's exam wallet (derived from their
 * exam code, see studentKeypair.ts) gets funded with -- the creator's own
 * connected wallet funds each student directly, in the same
 * `registerStudentV2` instruction as their registration
 * (RegisterStudents.tsx). The only funding path: there's no
 * self-registration and no shared treasury/relay fallback.
 *
 * ## Why this is small
 *
 * A student pays transaction fees and nothing else: `register_student_v2`
 * has the sponsor pre-create the student's submission, and
 * `close_candidate` refunds that rent after the dispute window. The
 * on-chain program also caps `fund_lamports` at
 * `MAX_STUDENT_FUND_LAMPORTS = 10_000_000`, so a funding figure above that
 * is not merely generous, it is rejected with `FundingTooLarge`.
 *
 * Worth recording how the cap once hid: rentEstimate.property.test.ts
 * asserted a funding *formula* stayed under the cap and passed, while the
 * constant the app actually sent was a flat 0.06 SOL -- a green suite said
 * nothing about the real value. Funding is therefore always derived from
 * `studentFundingLamports`, never a literal.
 *
 * An underfunded fee payer is a silent failure (see assertCanAfford's note
 * in rentEstimate.ts): the transaction is accepted by the RPC and then
 * simply never processed, which looks identical to an expiry, and
 * ensureStudentFunded is localnet-only so there is no production top-up to
 * recover with. That is why the ceiling below keeps real headroom.
 */

/**
 * Hard ceiling for one student, and the fallback when the session's shape
 * is not known at the call site.
 *
 * 0.008 SOL = 8,000,000 lamports, chosen against two bounds:
 *
 *   - the worst *supported* shape costs 6,185,240 lamports
 *     (question_count=120 with the flush count saturating at q, which
 *     happens at any duration >= ~12,855s), so this leaves 1.293x
 *     headroom -- clearing evaluateFundingGate's 1.25x default margin
 *     (fundingAudit.ts) with no room to spare and none wasted;
 *   - it is comfortably under MAX_STUDENT_FUND_LAMPORTS = 10_000_000, the
 *     on-chain cap.
 */
export const STUDENT_FUND_LAMPORTS_MAX = Math.round(0.008 * LAMPORTS_PER_SOL);

export type StudentFundInput = {
  questionCount?: number;
  durationSeconds?: number;
};

/**
 * What to pass as `fund_lamports` for one student: the exam's real shape
 * priced via `studentFundingLamports` (rentEstimate.ts), clamped to
 * `STUDENT_FUND_LAMPORTS_MAX` so a nonsense shape can still never exceed
 * the on-chain cap.
 *
 * Shape is optional because several call sites fund a batch before they
 * have the session in hand; without it the safe ceiling is used.
 */
export function studentFundLamportsFor({ questionCount, durationSeconds }: StudentFundInput = {}): number {
  if (questionCount === undefined || durationSeconds === undefined) {
    return STUDENT_FUND_LAMPORTS_MAX;
  }
  const { totalLamports } = studentFundingLamports({ questionCount, durationSeconds });
  return Math.min(STUDENT_FUND_LAMPORTS_MAX, totalLamports);
}

/**
 * Below this, `ensureStudentFunded`'s dev-only top-up kicks in -- see
 * studentIdentity.ts.
 *
 * 0.0015 SOL, down from 0.008. At 0.008 it was equal to
 * STUDENT_FUND_LAMPORTS_MAX, which would have made the localnet top-up
 * fire on every correctly-funded v2 student and then never settle. This
 * sits above the smallest real v2 requirement (a 1-question paper needs
 * 830,240 lamports) so a genuinely empty wallet is still topped up, and
 * below every funded one so a healthy wallet is left alone.
 */
export const STUDENT_ALREADY_FUNDED_THRESHOLD = Math.round(0.0015 * LAMPORTS_PER_SOL);
