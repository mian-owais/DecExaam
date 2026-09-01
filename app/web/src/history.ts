import type { PublicKey } from "@solana/web3.js";
import {
  getAccountsInfoChunked,
  listAllRegistrationRefs,
  readOnlyProgram,
  statusLabel,
  type RegistrationRef,
} from "./solana";
import {
  derivePdasFor,
  reduceRosterStats,
  type AttemptRef,
  type SessionRosterStats,
} from "./rollNumber";
import type { CandidateSubmissionAccount, CertificateAccount, TestSessionAccount } from "./hooks";

/**
 * Decodes one already-fetched account, guarded -- unlike Anchor's own
 * `fetchMultiple` (no try/catch, one bad account throws the whole batch),
 * a single undecodable account here just becomes `null`. Needed here
 * specifically because Home reads across every session a person has ever
 * touched, some of which may have been closed (see `close_session`'s own
 * doc comment on what survives that) or otherwise gone stale.
 */
function decodeGuarded<T>(typeName: string, info: { data: Buffer } | null): T | null {
  if (!info) return null;
  try {
    return readOnlyProgram.coder.accounts.decode(typeName, info.data) as unknown as T;
  } catch {
    return null;
  }
}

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
  certificate: { score: number; questionCount: number; issuedAt: number } | null;
  /** `certificate.issuedAt`, falling back to `session.startTime` -- the ordering key for the chart and the history table, oldest first. */
  sortKey: number;
};

/**
 * The single RPC path behind Home's taker view, for both populations (an
 * account holder's approved requests, and a name+CNIC lookup for a
 * teacher-registered student with no account). Exactly 3 calls flat,
 * regardless of how many tests are in `refs`: one chunked
 * `getMultipleAccounts` pass each for sessions, submissions, and
 * certificates.
 *
 * Every decode is guarded (see `decodeGuarded`) -- a closed session's
 * `TestSession` is gone, but its `Certificate` (self-contained: it carries
 * its own `score`/`questionCount`) can still exist, and a row for it must
 * still render rather than throw.
 */
export async function buildTakerAttempts(refs: AttemptRef[]): Promise<TakerAttempt[]> {
  if (refs.length === 0) return [];
  const pdas = await derivePdasFor(refs);

  const [sessionInfos, submissionInfos, certificateInfos] = await Promise.all([
    getAccountsInfoChunked(pdas.map((p) => p.sessionPda)),
    getAccountsInfoChunked(pdas.map((p) => p.submission)),
    getAccountsInfoChunked(pdas.map((p) => p.certificate)),
  ]);

  return pdas.map((p, i) => {
    const session = decodeGuarded<TestSessionAccount>("testSession", sessionInfos[i]);
    const submission = decodeGuarded<CandidateSubmissionAccount>("candidateSubmission", submissionInfos[i]);
    const certificate = decodeGuarded<CertificateAccount>("certificate", certificateInfos[i]);

    const questionCount = session?.questionCount ?? certificate?.questionCount ?? null;
    const certOut = certificate
      ? { score: certificate.score, questionCount: certificate.questionCount, issuedAt: certificate.issuedAt.toNumber() }
      : null;

    return {
      sessionPda: p.sessionPda,
      rollNumber: p.rollNumber,
      title: session?.name || null,
      status: session ? statusLabel(session.status) : null,
      questionCount,
      score: submission?.scored ? submission.score : null,
      hasSubmission: submission !== null,
      certificate: certOut,
      sortKey: certOut?.issuedAt ?? session?.startTime.toNumber() ?? 0,
    };
  });
}

export type CreatorRosterStatsBySession = Map<string, SessionRosterStats>;

/**
 * Cross-session stats for every test a wallet has created, in ONE pass
 * independent of test count -- 2 `getProgramAccounts` (one for
 * `listAllRegistrationRefs`, already paid by the caller for the session
 * list itself) + 2 chunked `getMultipleAccounts`, versus the 3N+1 calls a
 * naive per-session `fetchSessionRosterStats` loop would cost (10 tests =
 * 31 calls, 11 of them the expensive kind). See `listAllRegistrationRefs`'s
 * own doc comment for why this doesn't scan any single student's name or
 * CNIC hash off the wire.
 *
 * Sessions with zero registrations still get an explicit zeroed entry
 * (via `reduceRosterStats([], [], ...)`), so a brand-new test with no
 * students doesn't just silently disappear from the map.
 */
export async function buildCreatorRosterStats(
  mySessions: { pubkey: PublicKey; account: TestSessionAccount }[]
): Promise<CreatorRosterStatsBySession> {
  const out: CreatorRosterStatsBySession = new Map();
  if (mySessions.length === 0) return out;

  const mine = new Set(mySessions.map((s) => s.pubkey.toBase58()));
  const questionCountBySession = new Map(mySessions.map((s) => [s.pubkey.toBase58(), s.account.questionCount]));

  const allRefs: RegistrationRef[] = await listAllRegistrationRefs();
  const relevantRefs = allRefs.filter((r) => mine.has(r.sessionPda.toBase58()));

  if (relevantRefs.length > 0) {
    const pdas = await derivePdasFor(relevantRefs);
    const [submissionInfos, certificateInfos] = await Promise.all([
      getAccountsInfoChunked(pdas.map((p) => p.submission)),
      getAccountsInfoChunked(pdas.map((p) => p.certificate)),
    ]);

    const bySession = new Map<string, number[]>();
    pdas.forEach((p, i) => {
      const key = p.sessionPda.toBase58();
      const idxs = bySession.get(key);
      if (idxs) idxs.push(i);
      else bySession.set(key, [i]);
    });

    for (const [key, idxs] of bySession) {
      const submissions = idxs.map((i) => decodeGuarded<CandidateSubmissionAccount>("candidateSubmission", submissionInfos[i]));
      const certificates = idxs.map((i) => decodeGuarded<CertificateAccount>("certificate", certificateInfos[i]));
      out.set(key, reduceRosterStats(submissions, certificates, questionCountBySession.get(key) ?? null));
    }
  }

  for (const s of mySessions) {
    const key = s.pubkey.toBase58();
    if (!out.has(key)) out.set(key, reduceRosterStats([], [], s.account.questionCount));
  }
  return out;
}
