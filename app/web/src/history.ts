import type { PublicKey } from "@solana/web3.js";
import { connection, getAccountsInfoChunked, PROGRAM_ID, statusLabel } from "./solana";
import { decodeSession } from "./accountDecode";
import { v2AttemptFor } from "./v2Results";
import { listSubmissionsV2 } from "./v2Instructions";
import { reduceRosterStats, type SessionRosterStats } from "./rollNumber";
import type { CertificateData, TestSessionAccount } from "./hooks";

/** A (session, roll number) pair -- the minimal input needed to look a student's attempt up. */
export type AttemptRef = { sessionPda: PublicKey; rollNumber: number };

/** Green for a strong score, amber for a middling one, red for a weak one -- the shared three-tier read used by every score badge and chart bar in the app (ResultsPage's per-question table, both Home views, ScoreHistoryChart). */
export function scoreTone(pct: number): "success" | "warning" | "danger" {
  if (pct >= 0.8) return "success";
  if (pct >= 0.5) return "warning";
  return "danger";
}

export type TakerAttempt = {
  sessionPda: PublicKey;
  rollNumber: number;
  /** `TestSession.name`, or null if the session account couldn't be fetched (e.g. closed). Callers with a better title (a join request's or listing's) should prefer that first. */
  title: string | null;
  status: string | null;
  questionCount: number | null;
  score: number | null;
  hasSubmission: boolean;
  certificate: CertificateData | null;
  /** `certificate.issuedAt`, falling back to `session.startTime` -- the ordering key for the chart and the history table, oldest first. */
  sortKey: number;
};

/**
 * The single RPC path behind Home's taker view, for both populations (an
 * account holder's approved requests, and a name+roll lookup for a
 * teacher-registered student with no account). One chunked
 * `getMultipleAccounts` pass for the sessions, then per exam the verified
 * results tree (once published) or one scan of that exam's live
 * submissions -- shared across every roll in the same exam.
 *
 * Nothing is derived from a student's key: a submission records its own roll
 * number, and a published result is a leaf in the tree. A session that is
 * gone, or from the superseded layout, still yields a row (with no title)
 * rather than throwing, so one stale exam never blanks the history.
 */
export async function buildTakerAttempts(refs: AttemptRef[]): Promise<TakerAttempt[]> {
  if (refs.length === 0) return [];
  const sessionInfos = await getAccountsInfoChunked(refs.map((r) => r.sessionPda));

  // Shared across every row so a history holding several rolls in one exam
  // reads that exam's submissions once, not once per row.
  const liveRows = new Map<string, Awaited<ReturnType<typeof listSubmissionsV2>>>();

  return Promise.all(
    refs.map(async (ref, i): Promise<TakerAttempt> => {
      const decoded = sessionInfos[i] ? decodeSession(sessionInfos[i]!.data) : null;
      const session = decoded as unknown as TestSessionAccount | null;

      if (!session) {
        return {
          sessionPda: ref.sessionPda,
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

      const attempt = await v2AttemptFor(connection, PROGRAM_ID, ref.sessionPda, session, ref.rollNumber, liveRows).catch(
        () => ({ score: null, hasSubmission: false, certificate: null })
      );
      return {
        sessionPda: ref.sessionPda,
        rollNumber: ref.rollNumber,
        title: session.name || null,
        status: statusLabel(session.status),
        questionCount: session.questionCount,
        score: attempt.score,
        hasSubmission: attempt.hasSubmission,
        certificate: attempt.certificate,
        sortKey: attempt.certificate?.issuedAt ?? session.startTime.toNumber(),
      };
    })
  );
}

export type CreatorRosterStatsBySession = Map<string, SessionRosterStats>;

/**
 * Cross-session stats for every test a wallet has created, in ONE scan
 * independent of test count: all submissions are read once and grouped
 * client-side, rather than one `getProgramAccounts` per session, which is
 * the most credit-expensive call the app makes.
 *
 * Sessions with zero registrations still get an explicit zeroed entry, so a
 * brand-new test with no students doesn't just silently disappear from the
 * map.
 */
export async function buildCreatorRosterStats(
  mySessions: { pubkey: PublicKey; account: TestSessionAccount }[]
): Promise<CreatorRosterStatsBySession> {
  const out: CreatorRosterStatsBySession = new Map();
  if (mySessions.length === 0) return out;

  const byKey = new Map(mySessions.map((s) => [s.pubkey.toBase58(), s.account]));
  const rows = await listSubmissionsV2(connection, null, PROGRAM_ID);
  const bySession = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = r.testSession.toBase58();
    if (!byKey.has(key)) continue;
    const list = bySession.get(key);
    if (list) list.push(r);
    else bySession.set(key, [r]);
  }

  for (const [key, account] of byKey) {
    // Never-started rows become null: a submission exists for every
    // registered student from registration, so existence says nothing about
    // whether they sat the exam (see SubmissionV2Row.attempted).
    const submissions = (bySession.get(key) ?? []).map((r) => (r.attempted ? r : null));
    const publishedAt = account.resultsPublishedAt.toNumber();
    out.set(
      key,
      reduceRosterStats(
        submissions,
        account.questionCount,
        publishedAt > 0 ? { count: account.resultsCount, publishedAt } : null
      )
    );
  }
  return out;
}
