import { useCallback, useEffect, useRef, useState } from "react";
import { balanceOf, chainTime, provider, readExam } from "./chain";
import { isSessionId } from "./evm/encoding";
import {
  toCandidateAccount,
  toSessionAccount,
  type CandidateSubmissionAccount,
  type TestSessionAccount,
} from "./sessionShape";

// The account shapes live in sessionShape.ts, which is Node-safe so the
// tests and scripts can share the conversions. Re-exported here because
// this is where every page has always imported them from.
export type { CandidateSubmissionAccount, RosterRow, SessionStatus, TestSessionAccount } from "./sessionShape";

/**
 * A student's result, as the certificate view renders it.
 *
 * This used to mirror an on-chain `Certificate` account. There is no such
 * account any more: a certificate is a Merkle inclusion proof against the
 * session's published `resultsRoot`, and these three fields are read out
 * of the verified leaf (see examCertificates.ts). The type is kept because the
 * pages that display a certificate only ever needed these fields.
 */
export type CertificateData = {
  score: number;
  questionCount: number;
  /** Unix seconds. The session's `resultsPublishedAt`. */
  issuedAt: number;
};

/**
 * Runs `run` every `intervalMs`, but only while the tab is visible, and
 * once more the moment it becomes visible again.
 *
 * A hidden tab can't show the user anything, so polling from one is pure
 * waste -- and browsers throttle background timers anyway, so the cadence
 * was never what it claimed to be. Catching up on `visibilitychange`
 * means the first thing someone sees on returning is current, rather than
 * up to a full interval stale.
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
  }, [intervalMs, ...deps]);
}

/**
 * Whether the app can reach its RPC endpoint: true, false, or null while
 * the first check is in flight (or when `enabled` is false). Drives the
 * topbar's connection pill.
 *
 * The name predates the move to an EVM chain -- there is no validator to
 * be healthy -- but what it answers is unchanged: "will a read or a
 * transaction sent now get anywhere?"
 */
export function useValidatorHealth(enabled = true): boolean | null {
  const [healthy, setHealthy] = useState<boolean | null>(null);

  const check = useCallback(
    () =>
      enabled
        ? provider
            .getBlockNumber()
            .then(() => setHealthy(true))
            .catch(() => setHealthy(false))
        : Promise.resolve(),
    [enabled]
  );

  useEffect(() => {
    check();
  }, [check]);
  useVisiblePoll(check, 180_000, [check]);

  return enabled ? healthy : null;
}

/**
 * An address's native (AVAX) balance in wei, or null until the first read
 * lands or while no address is given. Format with `formatAvax`.
 */
export function useBalance(address: string | null): bigint | null {
  const [balance, setBalance] = useState<bigint | null>(null);

  const refresh = useCallback(() => {
    if (!address) return;
    balanceOf(address)
      .then(setBalance)
      .catch(() => {});
  }, [address]);

  useEffect(() => {
    if (!address) {
      setBalance(null);
      return;
    }
    refresh();
    // Three minutes is a long time to show a stale balance after the app
    // itself has just moved money, so anything that does can ask for an
    // immediate re-read.
    window.addEventListener(BALANCE_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(BALANCE_CHANGED_EVENT, refresh);
  }, [address, refresh]);
  useVisiblePoll(refresh, 180_000, [refresh]);

  return balance;
}

const BALANCE_CHANGED_EVENT = "decexam:balance-changed";

/**
 * Tells every mounted `useBalance` to re-read now. Call it after an
 * action that spends or receives AVAX (a confirmed transaction, the local
 * faucet) so the topbar does not lag behind what the user just did.
 */
export function notifyBalanceChanged(): void {
  window.dispatchEvent(new Event(BALANCE_CHANGED_EVENT));
}

/**
 * How often the session (and, when due, the student's paper) is re-read.
 *
 * There are no account subscriptions on this chain to fall back from: a
 * contract view call is the only way to see state change, so this
 * interval is the app's liveness. Six seconds is three Avalanche blocks,
 * and one `eth_call` per tick.
 */
const POLL_INTERVAL_MS = 6_000;

/**
 * How often the student's own paper is re-read alongside the session.
 *
 * A student's paper changes only when *they* submit, and every write path
 * already calls `refresh()` afterwards, so the periodic read exists only
 * to catch a write made from another device.
 */
const SUBMISSION_POLL_INTERVAL_MS = 30_000;

/**
 * How often the chain clock is re-read. Block time only drives countdown
 * and elapsed-time displays; `useLocalClock` ticks those locally between
 * syncs, so this just bounds drift.
 */
const CLOCK_SYNC_INTERVAL_MS = 180_000;

/**
 * Ticks once per second from the last chain-clock value in between
 * `useTestSessionState`'s periodic syncs, so countdowns and "time
 * remaining" displays update smoothly instead of jumping.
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
 * A test, one student's paper in it, and the chain clock, kept current by
 * polling.
 *
 * `sessionId` is the route's session id; `candidate` is the address of
 * the student's derived wallet, or null on pages that only watch the
 * test. Either may be null while the page is still working out what it
 * is looking at.
 *
 *   - `session` is null until loaded, and stays at its last value if a
 *     read fails (a transient RPC error must not blank the exam). It
 *     becomes null again only if the contract reports the test closed.
 *   - `submission` is null when the address is not registered.
 *   - `now` is chain time in Unix seconds; feed it to `useLocalClock`.
 *   - `refresh()` re-reads everything at once. Call it after a write.
 *   - `loaded` turns true once the first full read has finished, whether
 *     or not it found anything.
 */
export function useTestSessionState(sessionId: string | null, candidate: string | null) {
  const [session, setSession] = useState<TestSessionAccount | null>(null);
  const [submission, setSubmission] = useState<CandidateSubmissionAccount | null>(null);
  const [now, setNow] = useState<number | null>(null);
  // True once the first read has completed, whether or not the session
  // exists. Without it a caller cannot tell "still loading" from "no such
  // test", and shows a skeleton forever for a mistyped or closed id.
  const [loaded, setLoaded] = useState(false);
  const pollRef = useRef<() => void>(() => {});

  const sessionKey = sessionId && isSessionId(sessionId) ? sessionId.toLowerCase() : null;
  const candidateKey = candidate ? candidate.toLowerCase() : null;

  useEffect(() => {
    setSession(null);
    setSubmission(null);
    setLoaded(false);
    if (!sessionKey) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastClockSync = 0;
    let lastSubmissionRead = 0;

    const readState = async (includeSubmission: boolean) => {
      const wantSubmission = includeSubmission && candidateKey !== null;
      try {
        // Issued together so ethers folds them into one JSON-RPC batch.
        const [sessionView, candidateView] = await Promise.all([
          readExam.getSession(sessionKey),
          wantSubmission ? readExam.getCandidate(sessionKey, candidateKey) : null,
        ]);
        if (cancelled) return;
        setSession(toSessionAccount(sessionView));
        if (candidateView) {
          lastSubmissionRead = Date.now();
          setSubmission(toCandidateAccount(candidateView));
        }
      } catch {
        // Transient RPC failure: keep what is on screen and try again on
        // the next tick.
      }
    };

    const submissionDue = () => Date.now() - lastSubmissionRead >= SUBMISSION_POLL_INTERVAL_MS;

    const syncClock = async (force: boolean) => {
      if (!force && Date.now() - lastClockSync < CLOCK_SYNC_INTERVAL_MS) return;
      try {
        const t = await chainTime();
        lastClockSync = Date.now();
        if (!cancelled) setNow(t);
      } catch {
        // Keep ticking from the last sync.
      }
    };

    // Recursive setTimeout rather than setInterval, so a slow read can
    // never stack a second one behind it.
    const schedule = () => {
      timer = setTimeout(async () => {
        if (document.visibilityState === "visible") {
          await readState(submissionDue());
          await syncClock(false);
        }
        if (!cancelled) schedule();
      }, POLL_INTERVAL_MS);
    };

    const refreshAll = async () => {
      await readState(true);
      await syncClock(true);
      if (!cancelled) setLoaded(true);
    };

    pollRef.current = () => {
      void refreshAll();
    };

    void refreshAll().then(() => {
      if (!cancelled) schedule();
    });

    // A backgrounded tab skips its ticks entirely, so catch up the moment
    // it's looked at again.
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshAll();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sessionKey, candidateKey]);

  const refresh = useCallback(() => pollRef.current(), []);

  return { session, submission, now, refresh, loaded };
}
