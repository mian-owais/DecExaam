
/**
 * Tracks a submitTest() attempt that couldn't complete because the
 * network wasn't there to send it -- same `{startedAt, ...}` idiom as
 * pendingBatchStore.ts, including its self-clearing/graceful-degradation
 * stance (losing this hint on a storage failure just means a pending
 * submission won't auto-retry across a reload, nothing on-chain is
 * affected either way).
 *
 * Set when a submitTest attempt's final `.rpc()` throws something that
 * ISN'T an on-chain rejection (see TakeTest.tsx's `attemptSubmit`, which
 * classifies failures via chain.ts's `chainErrorCode`). Cleared once a
 * retry actually succeeds -- including the `AlreadyLocked` case, which
 * means an earlier attempt secretly already landed -- or once a retry
 * hits any OTHER on-chain rejection (e.g. `SessionNotUnlocked`, if a
 * teacher ended the exam while this was queued), which can never succeed
 * no matter how many times it's retried and is surfaced instead.
 */
const STORAGE_KEY = "decexam:pending-submissions";

/**
 * Entries are keyed by the test's session id in lowercase, so a link
 * written in mixed case finds the same entry as the route parameter.
 */
const keyOf = (sessionId: string) => sessionId.toLowerCase();

export type PendingSubmissionReason = "manual" | "integrity-violation" | "deadline-reached";
export type PendingSubmission = { requestedAt: number; reason: PendingSubmissionReason };

type Stored = Record<string, PendingSubmission>;

function readAll(): Stored {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function writeAll(all: Stored): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // See pendingBatchStore.ts's identical comment -- a downgrade, not a failure.
  }
}

export function markPendingSubmission(sessionId: string, reason: PendingSubmissionReason): void {
  const all = readAll();
  const key = keyOf(sessionId);
  // Preserve the earliest requestedAt across repeated attempts, same
  // reasoning as pendingBatchStore.ts's startedAt.
  const requestedAt = all[key]?.requestedAt ?? Date.now();
  all[key] = { requestedAt, reason };
  writeAll(all);
}

export function loadPendingSubmission(sessionId: string): PendingSubmission | null {
  return readAll()[keyOf(sessionId)] ?? null;
}

export function clearPendingSubmission(sessionId: string): void {
  const all = readAll();
  delete all[keyOf(sessionId)];
  writeAll(all);
}
