import { readExam, resultLogRange, statusLabel, type SessionEntry } from "./chain";
import { attemptFor } from "./examResults";
import { listSubmissions, type SubmissionRow } from "./examInstructions";
import { reduceRosterStats, type SessionRosterStats } from "./rollNumber";
import type { CertificateData } from "./hooks";
import { toSessionAccount } from "./sessionShape";

/**
 * Cross-test history for the two home pages: every test a student sat,
 * and the roster numbers for every test a creator runs.
 *
 * Vite-only (reads through chain.ts's shared contract handle).
 */

/** A (test, roll number) pair -- the minimum needed to look up one student's attempt. */
export type AttemptRef = { sessionId: string; rollNumber: number };

/** Maps a score ratio (0..1) to the same traffic-light tone used across the app. */
export function scoreTone(pct: number): "success" | "warning" | "danger" {
  if (pct >= 0.8) return "success";
  if (pct >= 0.5) return "warning";
  return "danger";
}

export type TakerAttempt = {
  sessionId: string;
  rollNumber: number;
  /** Null when the session no longer exists (closed after the dispute window). */
  title: string | null;
  status: string | null;
  questionCount: number | null;
  score: number | null;
  hasSubmission: boolean;
  certificate: CertificateData | null;
  /** Unix seconds: certificate issuance, else the test's start time. */
  sortKey: number;
};

/** How many tests' results are resolved at once. Each may walk a span of the event log. */
const ATTEMPT_CONCURRENCY = 4;

async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Resolves each (test, roll number) pair to the student's attempt there.
 *
 * The sessions are read together (one JSON-RPC batch). A published test's
 * result comes from its verified tree, which is cached by root after the
 * first load; an unpublished one from its live roster, read once per test
 * however many of the refs point at it. A ref whose test has been closed
 * comes back with null fields rather than being dropped, so the list
 * still shows that it existed.
 */
export async function buildTakerAttempts(refs: AttemptRef[]): Promise<TakerAttempt[]> {
  if (refs.length === 0) return [];
  const views = await Promise.all(refs.map((r) => readExam.getSession(r.sessionId)));
  const liveRows = new Map<string, SubmissionRow[]>();

  return mapPool(refs.map((ref, i) => ({ ref, view: views[i] })), ATTEMPT_CONCURRENCY, async ({ ref, view }) => {
    const session = toSessionAccount(view);
    if (!session) {
      return {
        sessionId: ref.sessionId.toLowerCase(),
        rollNumber: ref.rollNumber,
        title: null,
        status: null,
        questionCount: null,
        score: null,
        hasSubmission: false,
        certificate: null,
        sortKey: 0,
      };
    }

    const attempt = await attemptFor(
      readExam,
      session.sessionId,
      session,
      ref.rollNumber,
      () => resultLogRange(session),
      liveRows
    ).catch(() => ({ score: null, hasSubmission: false, certificate: null }));
    return {
      sessionId: session.sessionId,
      rollNumber: ref.rollNumber,
      title: session.name || null,
      status: statusLabel(session.status),
      questionCount: session.questionCount,
      score: attempt.score,
      hasSubmission: attempt.hasSubmission,
      certificate: attempt.certificate,
      sortKey: attempt.certificate?.issuedAt ?? session.startTime,
    };
  });
}

/** Roster stats keyed by lowercase session id. */
export type CreatorRosterStatsBySession = Map<string, SessionRosterStats>;

/** How many rosters are read at once. */
const ROSTER_CONCURRENCY = 4;

/**
 * Roster numbers for every one of a creator's tests.
 *
 * One roster read per test, a few at a time. (The Solana version made a
 * single scan of every submission the program held and bucketed it; a
 * contract has no "all rows" to scan, and a per-test roster read is one
 * cheap view call.) A test whose roster cannot be read is left out of the
 * map rather than failing the rest: the dashboard shows its other columns
 * without it.
 */
export async function buildCreatorRosterStats(mySessions: SessionEntry[]): Promise<CreatorRosterStatsBySession> {
  const out: CreatorRosterStatsBySession = new Map();
  await mapPool(mySessions, ROSTER_CONCURRENCY, async ({ sessionId, account }) => {
    try {
      const rows = await listSubmissions(readExam, sessionId);
      const submissions = rows.map((r) => (r.attempted ? r : null));
      const publishedAt = account.resultsPublishedAt;
      out.set(
        sessionId.toLowerCase(),
        reduceRosterStats(
          submissions,
          account.questionCount,
          publishedAt > 0 ? { count: account.resultsCount, publishedAt } : null
        )
      );
    } catch {
      // Left out; see above.
    }
  });
  return out;
}
