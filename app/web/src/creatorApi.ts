import type { IdType } from "./idFormat";
import type { Tier } from "./pricingRules";

export type CreatorStatus = "unauthenticated" | "none" | "pending" | "approved" | "rejected" | "removed";

// freeTestsUsed/tier are meaningful only once approved ("free"/0 otherwise,
// since there's no creators row to read a real value from) -- always
// present so callers never need an extra null-check just to show them.
export type CreatorStatusResult = { status: CreatorStatus; rejectionReason?: string | null; freeTestsUsed: number; tier: Tier };

export type TestUsage = { testPda: string; createdByWallet: string; tier: Tier; mcqCount: number; maxStudents: number | null; createdAt: string };

// Deliberately no `password` -- a test creator's identity IS the wallet
// (proven server-side via requireTeacherWallet's Sign-In-with-Solana
// check), never a separate credential. Otherwise identical to
// studentApi.ts's RegisterInput.
export type RegisterCreatorInput = {
  fullName: string;
  guardianName: string;
  countryResidence: string;
  idType: IdType;
  idNumber: string;
  email: string;
  mobile: string;
  institution: string;
  // Both optional -- see CreatorRegister.tsx's Branding section. Blank on
  // either falls back to DecExam's own logo/wordmark on every surface
  // that reads it (ClassResultSheet.tsx, certificateImage.ts).
  brandName?: string;
  brandLogoUri?: string;
};

/** What ClassResultSheet.tsx and certificateImage.ts actually render -- see fetchCreatorBrand below. Both fields null for a wallet with no creators row, or one that never set a brand. */
export type CreatorBrand = { brandName: string | null; brandLogoUri: string | null };

async function asJson<T>(res: Response): Promise<T> {
  // Same non-JSON/empty-body guard as studentApi.ts's asJson -- a missing
  // /api/* route falls through to the SPA's own index.html at status 200,
  // and this tells that apart from a genuine empty success response.
  const text = await res.text();
  let body: unknown = undefined;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      if (!res.ok) throw new Error(`request failed (${res.status})`);
      throw new Error(`unexpected non-JSON response from ${res.url || "the server"} (${res.status})`);
    }
  }
  if (!res.ok) throw new Error((body as { error?: string } | undefined)?.error || `request failed (${res.status})`);
  return body as T;
}

/** Requires an established teacher-wallet session (see teacherAuth.ts's useEnsureTeacherSession) -- 401s otherwise. */
export function registerCreator(input: RegisterCreatorInput): Promise<{ id: string; status: CreatorStatus }> {
  return fetch("/api/auth/creator-register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    credentials: "include",
  }).then((r) => asJson(r));
}

/** Never rejects on "not signed in as a teacher yet" -- that's the {status:"unauthenticated"} branch, not an error. */
export function fetchCreatorStatus(): Promise<CreatorStatusResult> {
  return fetch("/api/auth/creator-status", { credentials: "include" }).then((r) => asJson(r));
}

/** Mandatory bookkeeping call, one per test -- see api/auth/[action].ts's handleRecordTest for exactly what this does and why ordering matters. Requires an established teacher-wallet session. No `tier` here: the server looks up the caller's own creators.tier rather than trusting a client-supplied label. */
export function recordTest(input: { testPda: string; mcqCount: number }): Promise<TestUsage> {
  return fetch("/api/auth/record-test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    credentials: "include",
  }).then((r) => asJson(r));
}

/**
 * Unauthenticated on purpose -- see handleTestUsage's doc comment. Used by
 * RegisterStudents.tsx's client-side free-tier cap guard.
 *
 * Deadlined, unlike the other calls here, because of where it sits: it is
 * awaited in the middle of `runRegistrationBatch`, and its caller treats a
 * failure as "no cap" and carries on. A value we are willing to do without
 * must not be able to hold up a registration indefinitely -- and this one
 * reaches Postgres, which is deliberately allowed to autosuspend when idle,
 * so a cold start is the normal case rather than the exceptional one. On
 * timeout this rejects, the caller's `.catch(() => null)` takes over, and
 * registration proceeds uncapped.
 */
const TEST_USAGE_TIMEOUT_MS = 8_000;

export function fetchTestUsage(testPda: string): Promise<TestUsage | null> {
  return fetch(`/api/auth/test-usage?testPda=${encodeURIComponent(testPda)}`, {
    signal: AbortSignal.timeout(TEST_USAGE_TIMEOUT_MS),
  }).then((r) => {
    if (r.status === 404) return null;
    return asJson<TestUsage>(r);
  });
}

/**
 * Unauthenticated on purpose -- see handleCreatorBrand's doc comment.
 * Fetched by ResultsPage.tsx and CertificatePage.tsx, both fully public
 * pages with no session of their own. Always resolves to a value, never
 * a 404 -- a wallet with no brand set (or no creators row at all) comes
 * back as `{brandName: null, brandLogoUri: null}`, so every caller can
 * fall back to the app's own DecExam branding with the same `??` chain
 * regardless of why the brand is absent.
 *
 * Callers should wrap this in chainCache.ts's `cached()` keyed on the
 * wallet -- these pages can reload or poll often, and the brand almost
 * never changes.
 */
export function fetchCreatorBrand(wallet: string): Promise<CreatorBrand> {
  return fetch(`/api/auth/creator-brand?wallet=${encodeURIComponent(wallet)}`).then((r) => asJson<CreatorBrand>(r));
}

/**
 * Sets or changes the caller's own brand after registration -- the only
 * way an already-approved creator (or a grandfathered wallet, approved
 * with a fully null profile) can ever set a brand, since
 * registerCreator() above only accepts a profile write while status is
 * pending/rejected/removed. Requires an established teacher-wallet
 * session, same as registerCreator.
 */
export function updateCreatorBrand(input: { brandName?: string; brandLogoUri?: string }): Promise<CreatorBrand> {
  return fetch("/api/auth/creator-update-brand", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    credentials: "include",
  }).then((r) => asJson<CreatorBrand>(r));
}
