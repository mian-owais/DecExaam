import { useEffect } from "react";
import { useLocation } from "react-router-dom";

// Most pages fetch their data once on mount (a dashboard's test list, a
// roster, a results page before the key's revealed) and never refetch
// after that -- the only way to see a change made elsewhere (another
// signer approving, a student registering, a test unlocking) has been a
// manual browser refresh. A real reload, on a timer, fixes that
// everywhere at once instead of needing bespoke polling added to every
// page one at a time.
const REFRESH_INTERVAL_MS = 60_000;

// The one place a reload is actively harmful: a student mid-exam would
// lose their current question, any unsaved answer not yet written
// on-chain, and get dropped back to question 1 -- see TakeTest.tsx's own
// per-answer save calls, which this would otherwise interrupt mid-flight.
const EXAM_WINDOW_PATTERN = /\/session\/[^/]+\/take(\/|$|\?)/;

/** Reloads the page every REFRESH_INTERVAL_MS so data changed elsewhere
 * eventually shows up without the user having to hit refresh themselves --
 * except while a test taker is actively in their exam window. */
export function useAutoRefresh(): void {
  const { pathname } = useLocation();

  useEffect(() => {
    if (EXAM_WINDOW_PATTERN.test(pathname)) return;
    const id = setInterval(() => window.location.reload(), REFRESH_INTERVAL_MS);
    return () => clearInterval(id);
  }, [pathname]);
}
