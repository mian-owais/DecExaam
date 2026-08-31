import { useEffect, useRef } from "react";

/**
 * Re-runs `fn` on an interval, and immediately whenever the tab becomes
 * visible again.
 *
 * Built for the database-backed `/api/*` endpoints: Postgres reads behind a
 * Vercel Function, which cost no Solana RPC credits and so can be polled
 * often. Chain reads may use it too, but only at a deliberately long
 * interval and with `enabled` wired to whatever would otherwise contend
 * with them -- RegisterStudents polls its roster (a `getProgramAccounts`
 * scan, the most credit-expensive call this app makes) at 15s and disables
 * it entirely while a registration batch is running. See the interval
 * comments in hooks.ts for the per-call reasoning.
 *
 * Skipping hidden tabs matters more than it looks: a student leaves the
 * dashboard open in a background tab for hours, and polling it there would
 * be pure waste. The visibility listener is also what makes returning to
 * the tab feel instant rather than waiting out the remaining interval.
 */
export function usePoll(fn: () => void, intervalMs: number, enabled = true): void {
  // Held in a ref so a caller passing an inline arrow doesn't restart the
  // interval on every render.
  const saved = useRef(fn);
  saved.current = fn;

  useEffect(() => {
    if (!enabled) return;
    const run = () => {
      if (document.visibilityState === "visible") saved.current();
    };
    const id = setInterval(run, intervalMs);
    document.addEventListener("visibilitychange", run);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", run);
    };
  }, [intervalMs, enabled]);
}
