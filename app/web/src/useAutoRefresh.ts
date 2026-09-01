import { useEffect } from "react";
import { useLocation } from "react-router-dom";

// Most pages fetch their data once on mount (a dashboard's test list, a
// roster, a results page before the key's revealed) and never refetch
// after that -- the only way to see a change made elsewhere (another
// signer approving, a student registering, a test unlocking) has been a
// manual browser refresh. A reload on a timer fixes that everywhere at
// once instead of needing bespoke polling added to every page.
//
// The catch is that a reload is destructive: it throws away every piece
// of state the user has typed but not yet committed. So the timer below
// never reloads blindly -- it asks `isSafeToReload()` first and, when the
// answer is no, waits for the next tick instead of clobbering work in
// progress. A deferred reload is cheap (the data is stale for another
// minute); a reload that eats a half-written question paper is not.
// 5 minutes, not 1. Every tick is a full page reload, so it re-runs each
// page's mount-time fetches -- on the session dashboard that means a
// filtered getProgramAccounts for the roster plus another for the stats,
// the most credit-expensive calls the app makes, once a minute forever.
// The data that genuinely moves during an exam (session state, submissions)
// is polled directly by useTestSessionState every 6s and does not depend on
// this at all; what this backstops is slower-moving material like a roster
// or a listing, where a five-minute staleness window is unnoticeable.
const REFRESH_INTERVAL_MS = 300_000;

// Routes where a reload is *never* acceptable, regardless of what the
// heuristics below think:
//
//  - `/take`   a student mid-exam would lose their current question, any
//              answer not yet written on-chain, and get dropped back to
//              question 1 -- see TakeTest.tsx's per-answer save calls,
//              which this would otherwise interrupt mid-flight.
//  - authoring routes: the whole point of the page is a long-lived form
//              (a question paper, a roster paste, an 11-field
//              registration). None of them show data that changes
//              underneath the user, so periodic refresh buys nothing and
//              risks everything.
//  - `/`       Home. Everything it shows is HISTORY (past tests, past
//              scores), so a five-minute staleness window is meaningless --
//              but for a teacher-registered taker with no account, the
//              name+CNIC lookup result lives only in this render, nowhere
//              persisted. A reload here doesn't just show stale data, it
//              destroys the only copy and forces a re-lookup. Also spares
//              an idle tab from re-paying Home's getProgramAccounts calls
//              12x/hour for nothing.
const NEVER_RELOAD = [
  /\/session\/[^/]+\/take(\/|$|\?)/,
  /\/session\/[^/]+\/register(\/|$|\?)/,
  /^\/create(\/|$|\?)/,
  /^\/student\/register(\/|$|\?)/,
  /^\/$/,
];

// Pages opt in to "I have unsaved work" via useUnsavedWork() below. A
// module-level counter rather than context: the only consumer is the
// timer in this file, and threading a provider through the tree for a
// boolean that never needs to trigger a re-render would be strictly more
// machinery for the same result.
let unsavedCount = 0;

/**
 * Marks the calling page as holding unsaved user input while `dirty` is
 * true, which suppresses the periodic reload. Use it for state that would
 * genuinely hurt to lose (a partially filled form, a pending selection),
 * not for every piece of local state -- a suppressed refresh is a page
 * showing stale data.
 */
export function useUnsavedWork(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    unsavedCount += 1;
    return () => {
      unsavedCount -= 1;
    };
  }, [dirty]);
}

/** True when the focused element is somewhere the user could be typing. */
function isEditing(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * A reload is safe only when nothing on screen is holding user state.
 * Each check below is a case where the previous unconditional reload
 * visibly destroyed something:
 *
 *  - hidden tab: reloading a background tab wastes an RPC round-trip and
 *    a bundle re-parse for a view nobody is looking at. The visibility
 *    listener re-checks as soon as it comes back.
 *  - focused input: mid-sentence, the caret and the text both vanish.
 *  - open dialog: the modal unmounts and whatever it was confirming
 *    (often an in-flight signature -- see Modal's `dismissible=false`) is
 *    lost along with it.
 *  - text selection: the user is mid-copy, usually of a pubkey or hash
 *    they are about to paste somewhere.
 */
function isSafeToReload(): boolean {
  if (document.visibilityState !== "visible") return false;
  if (unsavedCount > 0) return false;
  if (isEditing()) return false;
  if (document.querySelector("[role='dialog'], .modal-backdrop")) return false;
  if (!(window.getSelection()?.isCollapsed ?? true)) return false;
  return true;
}

/** Reloads the page every REFRESH_INTERVAL_MS so data changed elsewhere
 * eventually shows up without the user having to hit refresh themselves --
 * skipping any tick where that would destroy work in progress. */
export function useAutoRefresh(): void {
  const { pathname } = useLocation();

  useEffect(() => {
    if (NEVER_RELOAD.some((re) => re.test(pathname))) return;

    // `due` latches once the interval has fired on an unsafe tick, so a
    // refresh that was skipped still happens the moment the page goes
    // quiet (tab refocused, input blurred) rather than silently waiting
    // out another full minute.
    let due = false;
    const attempt = () => {
      if (!isSafeToReload()) {
        due = true;
        return;
      }
      window.location.reload();
    };
    // Deferred a tick on purpose. During a `focusout` the browser has
    // already cleared the old activeElement but not yet set the new one,
    // so `isEditing()` reads as false in that gap -- checking
    // synchronously would let a user tabbing from one field to the next
    // trip a reload in the middle of the form they are filling in.
    let settleTimer: number | undefined;
    const settle = () => {
      if (!due) return;
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(attempt, 0);
    };

    const id = setInterval(attempt, REFRESH_INTERVAL_MS);
    document.addEventListener("visibilitychange", settle);
    document.addEventListener("focusout", settle);
    return () => {
      clearInterval(id);
      window.clearTimeout(settleTimer);
      document.removeEventListener("visibilitychange", settle);
      document.removeEventListener("focusout", settle);
    };
  }, [pathname]);
}
