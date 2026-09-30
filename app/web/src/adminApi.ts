import type { AccountRole } from "./studentApi";
import type { CreatorStatus } from "./creatorApi";
import type { Tier } from "./pricingRules";

export type ManagedUser = {
  id: string;
  fullName: string;
  email: string;
  institution: string;
  role: AccountRole;
  createdAt: string;
};

async function asJson<T>(res: Response): Promise<T> {
  // Same "text first, then parse" shape as studentApi.ts's asJson -- an
  // undeployed/misrouted /api/* route returns the SPA's own index.html at
  // status 200, and treating that as a real body silently mistypes every
  // caller's result instead of throwing.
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

export type UserFilters = { q?: string; role?: AccountRole | "" };

export function fetchAllUsers(filters: UserFilters = {}): Promise<ManagedUser[]> {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.role) params.set("role", filters.role);
  const query = params.toString();
  return get<ManagedUser[]>(`/api/auth/users${query ? `?${query}` : ""}`);
}

export const promoteToEditor = (studentId: string) =>
  send<{ id: string; role: AccountRole }>("/api/auth/promote", "POST", { studentId });

export const demoteToCandidate = (studentId: string) =>
  send<{ id: string; role: AccountRole }>("/api/auth/demote", "POST", { studentId });

/** Permanent -- see api/auth/[action].ts's handleDeleteUser for exactly what gets cascade-deleted vs. blocked. */
export const deleteUser = (studentId: string) =>
  send<void>("/api/auth/delete-user", "POST", { studentId });

export type CreatorRequest = {
  id: string;
  wallet: string;
  fullName: string | null;
  email: string | null;
  institution: string | null;
  status: CreatorStatus;
  requestedAt: string;
  decidedAt: string | null;
  rejectionReason: string | null;
  tier: Tier;
};

export type CreatorFilters = { q?: string; status?: CreatorStatus | "" };

export function fetchCreatorRequests(filters: CreatorFilters = {}): Promise<CreatorRequest[]> {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.status) params.set("status", filters.status);
  const query = params.toString();
  return get<CreatorRequest[]>(`/api/auth/creators${query ? `?${query}` : ""}`);
}

export const approveCreator = (creatorId: string) =>
  send<{ id: string; status: CreatorStatus }>("/api/auth/creator-approve", "POST", { creatorId });

export const rejectCreator = (creatorId: string, reason?: string) =>
  send<{ id: string; status: CreatorStatus }>("/api/auth/creator-reject", "POST", { creatorId, reason });

export const removeCreator = (creatorId: string, reason?: string) =>
  send<{ id: string; status: CreatorStatus }>("/api/auth/creator-remove", "POST", { creatorId, reason });

/** Admin-only. See api/auth/[action].ts's handleSetCreatorTier -- the only way a creator's tier ever changes. */
export const setCreatorTier = (creatorId: string, tier: Tier) =>
  send<{ id: string; tier: Tier }>("/api/auth/creator-set-tier", "POST", { creatorId, tier });

/**
 * One of a creator's tests. `registered`/`certified` are null when the
 * on-chain read failed -- the list still renders, with the counts shown as
 * unavailable rather than as a misleading zero.
 *
 * `tier`/`mcqCount`/`createdAt` are null for a test that exists on chain
 * but has no test_usage row, i.e. bookkeeping missed it.
 */
export type CreatorTest = {
  testPda: string;
  title: string | null;
  listed: boolean;
  tier: Tier | null;
  mcqCount: number | null;
  maxStudents: number | null;
  createdAt: string | null;
  registered: number | null;
  certified: number | null;
};

export type CreatorDetail = {
  wallet: string;
  /** False when the on-chain scan failed; every count will be null. */
  statsAvailable: boolean;
  tests: CreatorTest[];
};

export const fetchCreatorDetail = (creatorId: string) =>
  get<CreatorDetail>(`/api/auth/creator-detail?creatorId=${encodeURIComponent(creatorId)}`);

/** Removes every public listing for this creator's tests. Does not touch the chain. */
export const unlistCreatorTests = (creatorId: string) =>
  send<{ unlisted: number }>("/api/auth/creator-unlist-tests", "POST", { creatorId });

/** Deletes the creator account only. On-chain tests, registrations and certificates survive. */
export const deleteCreator = (creatorId: string) =>
  send<void>("/api/auth/creator-delete", "POST", { creatorId });

/**
 * Drops bookkeeping rows for tests whose on-chain account no longer exists.
 * Only rows the RPC confirms are gone; a failed chain read removes nothing
 * and returns 503. Does not refund free-tier quota.
 */
export const pruneCreatorTests = (creatorId: string) =>
  send<{ pruned: number; testPdas: string[] }>("/api/auth/creator-prune-tests", "POST", { creatorId });
