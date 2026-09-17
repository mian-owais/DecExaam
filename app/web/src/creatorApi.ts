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
};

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

/** Unauthenticated on purpose -- see handleTestUsage's doc comment. Used by RegisterStudents.tsx's client-side free-tier cap guard. */
export function fetchTestUsage(testPda: string): Promise<TestUsage | null> {
  return fetch(`/api/auth/test-usage?testPda=${encodeURIComponent(testPda)}`)
    .then((r) => {
      if (r.status === 404) return null;
      return asJson<TestUsage>(r);
    });
}
