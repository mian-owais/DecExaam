import type { RequestStatus } from "./db/schema";

export type TestListing = {
  testPda: string;
  title: string;
  creatorOrgName: string | null;
  description: string | null;
  eligibility: string | null;
  capacitySeats: number | null;
  allowCancellation: "true" | "false";
  createdByWallet: string;
  createdAt: string;
};

export type TestListingInput = {
  title: string;
  creatorOrgName?: string;
  description?: string;
  eligibility?: string;
  capacitySeats?: number | null;
  allowCancellation?: boolean;
};

export type MyRequest = {
  id: string;
  testPda: string;
  status: RequestStatus;
  requestedAt: string;
  rollNumber: number | null;
  rejectionReason: string | null;
  title: string | null;
  allowCancellation: "true" | "false" | null;
};

export type TeacherRequestRow = {
  id: string;
  status: RequestStatus;
  requestedAt: string;
  rollNumber: number | null;
  studentId: string;
  fullName: string;
  guardianName: string;
  idType: string;
  idNumberMasked: string;
  countryResidence: string;
  email: string;
  mobile: string;
  institution: string;
};

export type TeacherRequestsPage = { items: TeacherRequestRow[]; total: number; page: number; pageSize: number };

export type AuditEntry = {
  id: string;
  actorType: string;
  actorId: string;
  action: string;
  testPda: string;
  studentId: string | null;
  details: unknown;
  createdAt: string;
};

export type StudentNotification = { id: string; message: string; readAt: string | null; createdAt: string };

async function asJson<T>(res: Response): Promise<T> {
  // Parsed as text first so an unparseable body can be told apart from a
  // genuinely empty one. The previous `res.json().catch(() => ({}))`
  // collapsed both into `{}` and, on a 200, handed that back as if it
  // were the real payload -- which is not a hypothetical: when an
  // /api/* route is missing (an undeployed function, a rewrite catching
  // it, a CDN error page), the SPA's own index.html comes back with
  // status 200, and every caller then received `{}` typed as whatever it
  // asked for. A caller expecting a list crashed on `.filter`, and
  // fetchCurrentStudent() reported a signed-out visitor as signed in.
  const text = await res.text();
  let body: unknown = undefined;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      // A non-JSON error body is still the best error message available.
      if (!res.ok) throw new Error(`request failed (${res.status})`);
      throw new Error(`unexpected non-JSON response from ${res.url || "the server"} (${res.status})`);
    }
  }
  if (!res.ok) throw new Error((body as { error?: string } | undefined)?.error || `request failed (${res.status})`);
  return body as T;
}

function get<T>(url: string): Promise<T> {
  return fetch(url, { credentials: "include" }).then((r) => asJson<T>(r));
}

function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  return fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "include",
  }).then((r) => asJson<T>(r));
}

export const fetchAllTestListings = () => get<TestListing[]>("/api/tests/meta");
export const fetchTestListing = (pda: string) => get<TestListing>(`/api/tests/${pda}/meta`);
export const upsertTestListing = (pda: string, input: TestListingInput) =>
  send<{ ok: true }>(`/api/tests/${pda}/meta`, "POST", input);

export const submitJoinRequest = (pda: string) => send<{ id: string }>(`/api/tests/${pda}/requests`, "POST");
// The id moved from the path into the body when these two endpoints were
// merged into api/requests/[action].ts -- see that file for why.
export const cancelJoinRequest = (id: string) => send<{ ok: true }>("/api/requests/cancel", "POST", { id });
export const rejectJoinRequest = (id: string, reason?: string) =>
  send<{ ok: true }>("/api/requests/reject", "POST", { id, reason });

export type BatchRegisterResult = { requestId: string; ok: boolean; error?: string };
/**
 * `txSignature` per item is the transaction that actually registered *that*
 * student. A batch spans many transactions, so the top-level `txSignature`
 * is only a fallback for items that don't carry their own -- attributing
 * every row to the batch's first signature (as this used to) points ~90 of
 * 100 students' audit trail at a transaction they aren't in.
 */
export const batchRegister = (
  testPda: string,
  items: { requestId: string; rollNumber: number; txSignature?: string }[],
  txSignature: string
) => send<{ results: BatchRegisterResult[] }>("/api/requests/batch-register", "POST", { testPda, items, txSignature });

export type PreparedRegistration = { requestId: string; studentId: string; fullName: string; rollNumber: number };
export const prepareRegister = (testPda: string, requestIds: string[]) =>
  send<{ items: PreparedRegistration[] }>("/api/requests/prepare-register", "POST", { testPda, requestIds });

export type IssuedExamCode = { rollNumber: number; code: string };

/**
 * Stores the exam codes a registration batch generated.
 *
 * Called **before** the on-chain registration, not after: the derived
 * candidate pubkey is an input to `register_student_v2`, so the code must
 * exist first, and persisting it first means a crash mid-batch leaves a
 * recoverable code rather than a registered student whose credential is
 * gone. A code alone grants nothing until its registration lands.
 *
 * Idempotent server-side (`onConflictDoNothing` on the seat), so retrying
 * a partly-failed batch re-sends the same codes safely instead of
 * minting second ones that would derive different wallets.
 */
export const storeExamCodes = (testPda: string, codes: IssuedExamCode[]) =>
  send<{ stored: number; total: number }>("/api/requests/exam-codes", "POST", { testPda, codes });

/**
 * Deletes the codes for removed seats.
 *
 * Must follow every student removal on a v2 test. Roll numbers are reused
 * after a roster is emptied, and a seat's stored code is never overwritten
 * (that would strand an existing registration), so a code left behind is
 * handed to whoever next takes that roll -- while the previous holder's
 * slip still derives their wallet.
 */
export const deleteExamCodes = (testPda: string, rollNumbers: number[]) =>
  send<{ removed: number }>("/api/requests/exam-codes", "DELETE", { testPda, rollNumbers });

/** Every code for one of the caller's own tests, for printing or reprinting a lost slip. */
export const fetchExamCodes = (testPda: string) =>
  get<{ items: IssuedExamCode[] }>(`/api/requests/exam-codes?testPda=${encodeURIComponent(testPda)}`);

export type TeacherRequestsQuery = { q?: string; status?: string; country?: string; sort?: string; page?: number };
export function fetchTeacherRequests(pda: string, query: TeacherRequestsQuery): Promise<TeacherRequestsPage> {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.status) params.set("status", query.status);
  if (query.country) params.set("country", query.country);
  if (query.sort) params.set("sort", query.sort);
  if (query.page) params.set("page", String(query.page));
  return get<TeacherRequestsPage>(`/api/tests/${pda}/requests?${params.toString()}`);
}

export const fetchMyRequests = () => get<MyRequest[]>("/api/students/requests");
export const fetchNotifications = () => get<StudentNotification[]>("/api/students/notifications");
export const markNotificationRead = (id: string) => send<{ ok: true }>(`/api/students/notifications?id=${id}`, "PATCH");
export const fetchAuditLog = (pda: string, studentId?: string) =>
  get<AuditEntry[]>(`/api/tests/${pda}/audit${studentId ? `?studentId=${studentId}` : ""}`);
