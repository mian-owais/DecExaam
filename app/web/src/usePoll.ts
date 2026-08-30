import { useEffect, useRef } from "react";

/**
 * Re-runs `fn` on an interval, and immediately whenever the tab becomes
 * visible again.
 *
 * Intended for the database-backed `/api/*` endpoints only. Those are
 * Postgres reads behind a Vercel Function and cost no Solana RPC credits,
 * so they can be polled often; anything that reaches the chain
 * (listTestSessions, the account fetches in hooks.ts) must not use this --
 * see the interval comments in hooks.ts for why.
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
