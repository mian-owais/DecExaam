import { useCallback, useEffect, useRef, useState } from "react";
import * as anchor from "@coral-xyz/anchor";
import type { PublicKey } from "@solana/web3.js";
import { useConnection } from "@solana/wallet-adapter-react";
import {
  chainTime,
  connection as rpcConnection,
  readOnlyProgram,
  rpcFailoverStats,
  submissionPda,
} from "./solana";
import { decodeSession, decodeSubmission, isLegacySession } from "./accountDecode";

export type QuestionAnswerKeyAccount = {
  accepted: Buffer[];
};

/**
 * A `TestSessionV2` account, as decoded by accountDecode.ts.
 *
 *  - `approvalBitmap` is a popcount for "how many have approved" and a
 *    bitmask over `signers` for "who".
 *  - `revealedAnswerKey` is a flat `number[]`, one byte per question.
 *  - Answers are always one byte, so there is no per-session byte cap.
 *  - `revealThreshold`/`revealApprovalBitmap` gate the answer-key reveal
 *    independently of the unlock.
 */
export type TestSessionAccount = {
  authority: PublicKey;
  /** Who paid, and who every close refunds. Equals `authority` on an unsponsored test. */
  rentPayer: PublicKey;
  name: string;
  signers: PublicKey[];
  threshold: number;
  approvalBitmap: number;
  revealThreshold: number;
  revealApprovalBitmap: number;
  startTime: anchor.BN;
  isUnlocked: boolean;
  questionCount: number;
  durationSeconds: anchor.BN;
  questionsContentHash: number[];
  questionsUri: string;
  contentKeyCommitment: number[];
  questionsDecryptionKey: number[];
  contentKeyRevealed: boolean;
  answerKeyCommitment: number[];
  /** Flat, one byte per question. */
  revealedAnswerKey: number[];
  keyRevealed: boolean;
  salt: number[];
  status: Record<string, unknown>;
  disputeWindowSeconds: number;
  /** Registered candidates. `publish_results` requires the tree to cover exactly this many. */
  submissionsCount: number;
  resultsCount: number;
  resultsRoot: number[];
  /** Zero until `publish_results`, and the clock the dispute window counts from. */
  resultsPublishedAt: anchor.BN;
  bump: number;
};

export type CandidateSubmissionAccount = {
  candidate: PublicKey;
  testSession: PublicKey;
  /** What makes a roll -> pubkey map possible at all. */
  rollNumber: number;
  rentPayerKind: Record<string, unknown>;
  /** One byte per question; 0xFF means unanswered. */
  answers: number[];
  /** Seconds since `startTime`, per question. */
  timestamps: number[];
  locked: boolean;
  score: number;
  scored: boolean;
  bump: number;
};

/**
 * One student's published result: the proven Merkle leaf, in the shape the
 * pages show. There is no per-student certificate account -- a result is a
 * proof against `TestSessionAccount.resultsRoot`.
 */
export type CertificateData = {
  score: number;
  questionCount: number;
  issuedAt: number;
};

/**
 * `setInterval` that skips ticks while the tab is hidden, and fires once
 * immediately when it becomes visible again.
 *
 * Every RPC-backed poller in this file goes through it. A plain interval
 * keeps billing for a tab nobody is looking at -- a student who leaves
 * the dashboard open overnight was, before this, worth ~14,000 session
 * polls by morning for a page not on screen. Firing on the way back in
 * is what keeps that saving invisible: the data is refreshed before the
 * tab has finished painting, rather than showing a stale value until the
 * next tick would have landed.
 *
 * `usePoll` does the same thing for the `/api/*` endpoints; this exists
 * separately because these callers need the interval id and an immediate
 * first run under their own control.
 */
function useVisiblePoll(run: () => void, intervalMs: number, deps: unknown[]): void {
  const saved = useRef(run);
  saved.current = run;

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") saved.current();
    };
    const interval = setInterval(tick, intervalMs);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `deps` is the caller's own dependency list
  }, [intervalMs, ...deps]);
}

/**
 * `enabled: false` silences the check entirely (returns null, polls
 * nothing). Layout passes false on the exam route: a student sitting a
 * timed test is not consulting a connection pill, and during a failover
 * every avoidable call is competing for the fallback's request budget with
 * the poll that actually matters.
 */
export function useValidatorHealth(enabled = true): boolean | null {
  const { connection } = useConnection();
  const [healthy, setHealthy] = useState<boolean | null>(null);

  const check = useCallback(
    () =>
      enabled
        ? connection
            .getVersion()
            .then(() => setHealthy(true))
            .catch(() => setHealthy(false))
        : Promise.resolve(),
    [connection, enabled]
  );

  useEffect(() => {
    check();
  }, [check]);

  // 180s, and only while the tab is on screen. This drives a status pill
  // that says "connected" or "unreachable" -- nobody is watching it change,
  // and it is mounted on every page in the app, so it was the single
  // most-repeated call in the whole client for a two-word label.
  useVisiblePoll(check, 180_000, [check]);

  return enabled ? healthy : null;
}

export function useBalance(publicKey: PublicKey | null): number | null {
  const { connection } = useConnection();
  const [balance, setBalance] = useState<number | null>(null);

  const refresh = useCallback(() => {
    if (!publicKey) return;
    connection
      .getBalance(publicKey)
      .then(setBalance)
      .catch(() => {});
  }, [connection, publicKey]);

  useEffect(() => {
    if (!publicKey) {
      setBalance(null);
      return;
    }
    refresh();
  }, [publicKey, refresh]);

  // A wallet balance changes when its owner signs something, which they
  // did deliberately and already know about; it does not need re-reading
  // every four seconds -- nor at all while the tab is in the background.
  // 180s: a balance readout in the topbar. Anything that spends SOL
  // refreshes it directly, so the poll is only for drift.
  useVisiblePoll(refresh, 180_000, [refresh]);

  return balance;
}

// How often the session poller runs. 6s rather than the original 2s: this
// hook is mounted on the three busiest pages (TakeTest, SessionDashboard,
// ResultsPage) and nothing it watches changes faster than a human can act.
// At 2s a single student sitting a one-hour exam cost ~7,900 RPC calls, so
// one 30-candidate exam ran to roughly a quarter of a 1M monthly credit
// allowance; the whole hook now costs about a twelfth of that.
const POLL_INTERVAL_MS = 6_000;

/**
 * The session poll while the app is running on its fallback RPC endpoint.
 *
 * Failover means the primary is rate-limiting, and the fallback has its own
 * (tighter) ceiling -- on the free tier, 10 requests/second for the whole
 * deployment. At 6s each student costs ~0.2 req/s, so a 50-candidate exam
 * saturates it and the failover stops helping anyone. Backing off while
 * degraded is what keeps a large exam inside that ceiling; it costs nothing
 * in normal operation, where this branch never runs.
 */
const FALLBACK_POLL_INTERVAL_MS = 15_000;

/**
 * How often the candidate's own submission is folded into the poll.
 *
 * It changes when *this* student saves an answer -- something they just did,
 * and which now triggers an immediate `refresh()` at the call site. The
 * background read only has to catch changes made elsewhere (a teacher
 * finalizing, a save from another device), which no one is watching for
 * second by second. The session account, by contrast, is what every student
 * is waiting on for "unlocked" and "ended", so it is read on every tick.
 */
const SUBMISSION_POLL_INTERVAL_MS = 30_000;

/**
 * How often the chain clock is re-read, in wall-clock time rather than
 * "every Nth poll" -- the poll interval is no longer fixed (see
 * FALLBACK_POLL_INTERVAL_MS), so a tick count would silently stretch the
 * sync to 7+ minutes whenever the app was degraded.
 */
const CLOCK_SYNC_INTERVAL_MS = 180_000;

/**
 * A 1-second local clock, seeded from the polled chain time and re-seeded
 * whenever a fresh one lands.
 *
 * `useTestSessionState` deliberately only re-reads the chain clock once a
 * minute (`CLOCK_SYNC_EVERY` x `POLL_INTERVAL_MS`), because `getSlot` +
 * `getBlockTime` were half of everything this hook spent on RPC. The
 * catch is that any countdown driven straight off that value sits
 * completely frozen for 60 seconds and then jumps by 60 -- which reads,
 * correctly, as a broken timer.
 *
 * Ticking locally in between costs nothing and keeps the display smooth.
 * Drift between syncs is a second or two, and this is display-only: the
 * program gates on its own clock regardless of what a browser shows.
 */
export function useLocalClock(now: number | null): number | null {
  const [localNow, setLocalNow] = useState<number | null>(null);
  useEffect(() => {
    if (now === null) return;
    setLocalNow(now);
    const interval = setInterval(() => setLocalNow((n) => (n === null ? null : n + 1)), 1000);
    return () => clearInterval(interval);
  }, [now]);
  return localNow;
}

/**
 * Polls a TestSession (and, if `candidate` is given, its CandidateSubmission)
 * plus the chain clock every 2s. Uses the read-only program, so this works
 * for spectators with no wallet connected at all.
 *
 * Also returns `refresh()`, an immediate out-of-band poll callers can
 * invoke right after their own mutating action (approve/unlock/end
 * test/finalize) confirms -- otherwise the UI only reflects that change
 * whenever the next 2s tick happens to land, which reads as "the button
 * doesn't update -- I have to reload the page" if a poll fired just
 * before the transaction confirmed and the next one is still a couple
 * seconds out.
 */
export function useTestSessionState(sessionPda: PublicKey | null, candidate: PublicKey | null) {
  const [session, setSession] = useState<TestSessionAccount | null>(null);
  const [submission, setSubmission] = useState<CandidateSubmissionAccount | null>(null);
  // True when the address holds a session from the superseded layout, which
  // this app does not read. Lets a page say so instead of spinning forever.
  const [legacy, setLegacy] = useState(false);
  const [now, setNow] = useState<number | null>(null);
  // Distinguishes "haven't polled yet for this candidate" from "polled and
  // genuinely found nothing" -- without this, switching to a new candidate
  // (e.g. clicking a roll number's "details" link) briefly renders
  // `!submission` as true during the first RPC round-trip, which looks
  // identical to a real "no submission found" result for a second or two.
  const [loaded, setLoaded] = useState(false);
  const pollRef = useRef<() => void>(() => {});

  // Depend on the base58 string, not the PublicKey object: some callers
  // derive `candidate` from `Keypair.publicKey`, which constructs a new
  // PublicKey instance on every access -- an object-identity dependency
  // would restart this effect (and reset session/submission to null) on
  // every render, forever.
  const sessionKey = sessionPda?.toBase58() ?? null;
  const candidateKey = candidate?.toBase58() ?? null;

  useEffect(() => {
    setSession(null);
    setSubmission(null);
    setLegacy(false);
    setLoaded(false);
    if (!sessionPda) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastClockSync = 0;
    let lastSubmissionRead = 0;

    const subPda = candidate ? submissionPda(sessionPda, candidate) : null;

    /**
     * One request per tick, widened to include the candidate's own
     * submission only when that is due.
     *
     * The session account is byte-identical for every candidate sitting the
     * exam; the submission is personal. Asked for together every tick -- as
     * this used to -- the parameters differ per student, so the session read
     * can never be shared and costs one upstream call per student per tick.
     * Asked for alone, it is the same request from all of them and collapses
     * to a single call in api/rpc.ts's cache, which is what turns an
     * O(students) cost into O(1).
     *
     * Note what this deliberately does NOT do: split them into two
     * independent polls. That would make the session read shareable too, but
     * at 6s and 30s it is twelve requests a minute instead of ten -- a 20%
     * *increase* against the primary endpoint, which is the one whose rate
     * limiting started all of this. Widening one request instead keeps the
     * count exactly as it was and still leaves four in five of them
     * shareable.
     */
    const readAccounts = async (includeSubmission: boolean) => {
      const wantSubmission = includeSubmission && subPda !== null;
      try {
        const infos = wantSubmission
          ? await rpcConnection.getMultipleAccountsInfo([sessionPda, subPda!])
          : [await rpcConnection.getAccountInfo(sessionPda)];
        if (cancelled) return;

        if (infos[0]) {
          const decoded = decodeSession(infos[0].data);
          // Null means unrecognised, too short, or undecodable. Leave the
          // last good value alone rather than blanking a page mid-exam.
          if (decoded) setSession(decoded as unknown as TestSessionAccount);
          else if (isLegacySession(infos[0].data)) setLegacy(true);
        }
        if (wantSubmission) {
          lastSubmissionRead = Date.now();
          let next: CandidateSubmissionAccount | null = null;
          if (infos[1]) {
            try {
              next = decodeSubmission(infos[1].data) as unknown as CandidateSubmissionAccount | null;
            } catch {
              // Undecodable: treat as absent rather than blanking the page.
            }
          }
          setSubmission(next);
        }
      } catch {
        // RPC unreachable -- keep whatever was last known rather than
        // blanking the page mid-exam.
      }
    };

    const submissionDue = () => Date.now() - lastSubmissionRead >= SUBMISSION_POLL_INTERVAL_MS;

    // TakeTest.tsx runs a 1s local ticker seeded from this value (see
    // `localNow` there), so re-reading it on every poll bought nothing and
    // bought it at two RPC calls a time -- getSlot plus getBlockTime were
    // half of everything this hook spent. Drift between syncs is a second
    // or two on a display-only countdown; the program gates on its own
    // clock regardless of what the browser shows.
    const syncClock = async (force: boolean) => {
      if (!force && Date.now() - lastClockSync < CLOCK_SYNC_INTERVAL_MS) return;
      try {
        const t = await chainTime();
        lastClockSync = Date.now();
        if (!cancelled) setNow(t);
      } catch {
        // ignore -- the local ticker carries on from the last good value
      }
    };

    const pollIntervalMs = () =>
      rpcFailoverStats?.().usingFallback ? FALLBACK_POLL_INTERVAL_MS : POLL_INTERVAL_MS;

    // Self-scheduling rather than setInterval: the interval is now a
    // function of whether the app is on its fallback endpoint, which a
    // fixed timer set at mount could never notice changing.
    const schedule = () => {
      timer = setTimeout(async () => {
        // Hidden tabs don't poll. This hook is mounted on the three busiest
        // pages, so a backgrounded tab was quietly spending 600 RPC calls
        // an hour on a session nobody could see.
        if (document.visibilityState === "visible") {
          await readAccounts(submissionDue());
          await syncClock(false);
        }
        if (!cancelled) schedule();
      }, pollIntervalMs());
    };

    // A forced refresh always re-reads the submission: it follows a
    // mutation the caller just made, which is exactly the case the slow
    // background cadence is no longer covering.
    const refreshAll = async () => {
      await readAccounts(true);
      await syncClock(true);
      if (!cancelled) setLoaded(true);
    };

    pollRef.current = () => {
      // An out-of-band refresh follows a mutation the user just made, so it
      // re-syncs the clock too rather than waiting for the next scheduled
      // sync.
      void refreshAll();
    };

    void refreshAll().then(() => {
      if (!cancelled) schedule();
    });

    // Coming back to a tab forces a full refresh rather than waiting out
    // the interval, so the returning view is never stale.
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshAll();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional, see comment above
  }, [sessionKey, candidateKey]);

  const refresh = useCallback(() => pollRef.current(), []);

  return { session, submission, now, refresh, loaded, legacy };
}
