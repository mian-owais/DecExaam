import type { IdType } from "./idFormat";

export type CreatorStatus = "unauthenticated" | "none" | "pending" | "approved" | "rejected" | "removed";

export type CreatorStatusResult = { status: CreatorStatus; rejectionReason?: string | null };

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
