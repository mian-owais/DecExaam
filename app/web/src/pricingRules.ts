/**
 * The single source of truth for every pricing number DecExam has --
 * Free/Extended MCQ ceilings, the Free tier's test/student caps, and
 * Extended's per-student price. Read by three places that must never
 * quietly disagree: the Pricing page's marketing copy and calculator,
 * CreateSession.tsx's read-only plan line, and api/auth/[action].ts's
 * server-side enforcement. Deliberately plain .ts, not .tsx -- api/ files
 * already import plain src/*.ts utilities (idFormat.ts, db/schema.ts) but
 * never components, so this has to stay free of any React/icon/JSX
 * dependency to be importable from both sides.
 *
 * A creator's tier is admin-assigned (see AdminCreators.tsx,
 * creators.tier in db/schema.ts), not chosen by the creator -- there is
 * no picker anywhere in this app anymore.
 */

export type Tier = "free" | "extended";

export const FREE_MAX_TESTS = 4;
export const FREE_MAX_MCQS = 20;
export const FREE_MAX_STUDENTS = 10;
export const FREE_PRICE_USD = 0;

export const EXTENDED_MAX_MCQS = 120;

/**
 * US dollars per student, per test.
 *
 * The unit is in the name on purpose. This was `EXTENDED_PRICE = 50` in
 * rupees, and a bare `EXTENDED_PRICE` is exactly how a 25x unit error
 * ships unnoticed: nothing about the number 2 says which currency it is,
 * and nothing about the number 50 said so either.
 *
 * Display-only today. Nothing bills against it -- the server's tier
 * enforcement below is about MCQ ceilings, not money -- so this drives
 * the Pricing page's cards, worked examples and estimator and nothing
 * else. When the live-rate quote lands it becomes the base price that
 * the fee formula marks up, not the figure shown directly.
 */
export const EXTENDED_PRICE_USD = 2;

// The ceiling for any test regardless of tier.
export const MAX_SUPPORTED_MCQS = EXTENDED_MAX_MCQS;

/** Server-side enforcement: is `mcqCount` actually within the account's assigned tier's ceiling? */
export function mcqCountFitsTier(tier: Tier, mcqCount: number): boolean {
  if (tier === "free") return mcqCount <= FREE_MAX_MCQS;
  return mcqCount <= EXTENDED_MAX_MCQS;
}
