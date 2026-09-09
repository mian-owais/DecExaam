/**
 * The single source of truth for every pricing number DecExam has --
 * Free/Standard/Extended MCQ ceilings, the Free tier's test/student
 * caps, and the two paid per-student prices. Read by three places that
 * must never quietly disagree: the Pricing page's marketing copy and
 * calculator, CreateSession.tsx's tier selector, and api/auth/[action].ts's
 * server-side re-validation of a claimed tier. Deliberately plain .ts,
 * not .tsx -- api/ files already import plain src/*.ts utilities
 * (idFormat.ts, db/schema.ts) but never components, so this has to stay
 * free of any React/icon/JSX dependency to be importable from both sides.
 */

export type PaidTierName = "standard" | "extended";
export type Tier = "free" | PaidTierName;

export const FREE_MAX_TESTS = 4;
export const FREE_MAX_MCQS = 20;
export const FREE_MAX_STUDENTS = 10;
export const FREE_PRICE = 0;

export const STANDARD_MAX_MCQS = 60;
export const STANDARD_PRICE = 15;

export const EXTENDED_MAX_MCQS = 120;
export const EXTENDED_PRICE = 30;

// The ceiling for any *paid* test -- unrelated to FREE_MAX_MCQS, which
// gates the free tier specifically. A 90-question test is unsupported
// under Free but perfectly valid under Extended.
export const MAX_SUPPORTED_MCQS = EXTENDED_MAX_MCQS;

/** Which paid tier a question count falls into, or null if it exceeds every tier this pricing model supports. Free is never auto-derived here -- it's an explicit choice a creator opts into (see CreateSession.tsx), not something implied by a low question count alone. */
export function deriveTier(mcqCount: number): PaidTierName | null {
  if (mcqCount <= STANDARD_MAX_MCQS) return "standard";
  if (mcqCount <= EXTENDED_MAX_MCQS) return "extended";
  return null;
}

export function priceForTier(tier: PaidTierName): number {
  return tier === "standard" ? STANDARD_PRICE : EXTENDED_PRICE;
}

/** Server-side re-validation: is `mcqCount` actually within the claimed tier's ceiling? Never trust a client-supplied tier label alone. */
export function mcqCountFitsTier(tier: Tier, mcqCount: number): boolean {
  if (tier === "free") return mcqCount <= FREE_MAX_MCQS;
  if (tier === "standard") return mcqCount <= STANDARD_MAX_MCQS;
  return mcqCount <= EXTENDED_MAX_MCQS;
}
