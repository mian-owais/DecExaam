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
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error || `request failed (${res.status})`);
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
export const cancelJoinRequest = (id: string) => send<{ ok: true }>(`/api/requests/${id}/cancel`, "POST");
export const rejectJoinRequest = (id: string, reason?: string) =>
  send<{ ok: true }>(`/api/requests/${id}/reject`, "POST", { reason });

export type BatchRegisterResult = { requestId: string; ok: boolean; error?: string };
export const batchRegister = (testPda: string, items: { requestId: string; rollNumber: number }[], txSignature: string) =>
  send<{ results: BatchRegisterResult[] }>("/api/requests/batch-register", "POST", { testPda, items, txSignature });

export type PreparedRegistration = { requestId: string; studentId: string; fullName: string; cnicHash: number[]; rollNumber: number };
export const prepareRegister = (testPda: string, requestIds: string[]) =>
  send<{ items: PreparedRegistration[] }>("/api/requests/prepare-register", "POST", { testPda, requestIds });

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
