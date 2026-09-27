/**
 * A `fetch` for web3.js's `Connection` that keeps one RPC endpoint primary
 * and reaches for a second only when the first refuses to serve.
 *
 * The app runs on Solana's free public devnet endpoint, which rate-limits
 * hard -- hard enough that a real student on mobile was shown
 * `429 Connection rate limits exceeded` mid-session. The answer is not to
 * move everything to a paid provider (that spends credits on the ~99% of
 * calls the free endpoint serves perfectly well) but to treat the paid one
 * as an escape hatch for exactly the moments the free one gives up, which
 * is when an exam is under way.
 *
 * Two things make this worth more than it looks:
 *
 *  - web3.js already retries a 429 **on the same endpoint**, five times
 *    with exponential backoff (500ms, 1s, 2s, 4s) before giving up. That
 *    is ~7.5s of a student staring at a stalled page, and it is spent
 *    asking the endpoint that just said no. Returning a *successful*
 *    response from the fallback skips that entirely: web3.js sees a 200
 *    and never enters its backoff loop.
 *  - after a failure, the next minute of traffic goes to the fallback
 *    directly (`cooldownMs`), so a rate-limit storm doesn't re-pay the
 *    doomed primary call on every single request. The cooldown expiring is
 *    what probes the primary again, so traffic returns to free as soon as
 *    the limit lifts, without anyone intervening.
 *
 * Deliberately transport-level rather than a wrapper around each RPC
 * method: it covers every call in the app, including the ones inside
 * Anchor and inside `confirmTransaction`, none of which this codebase
 * routes by hand.
 *
 * WebSocket subscriptions are NOT covered -- `wsEndpoint` is a single URL
 * web3.js dials once, with no per-request hook to intercept. Subscriptions
 * stay on the primary. In practice `confirmTransaction` also polls over
 * HTTP, which this does cover, so a saturated primary degrades
 * confirmation latency rather than breaking it.
 *
 * No provider is named here, or anywhere else in the source -- both
 * endpoints are values read from the environment (see rpcConfig.ts).
 */

/**
 * Statuses that mean "this endpoint did not process the request", so the
 * same body may be sent elsewhere.
 *
 * Retrying is safe even for `sendTransaction`: a Solana transaction is
 * idempotent by signature, so a double submission of the same signed
 * bytes is deduplicated by the cluster rather than applied twice. That
 * makes a 5xx -- where the primary may or may not have forwarded it --
 * safe to retry, which it would not be for a non-idempotent API.
 */
const RETRIABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

const DEFAULT_COOLDOWN_MS = 60_000;

/**
 * How long one endpoint gets before the request is abandoned and the next
 * is tried.
 *
 * This exists because `fetch` has no default timeout. Without it the whole
 * failover was blind to the most disabling failure mode there is: an
 * endpoint that accepts the connection and then never answers. A 429 or a
 * 5xx is a *response*, and a refused connection *throws* -- both were
 * handled. A request that simply hangs is neither, so it would sit there
 * forever and the fallback would never be reached. That is what a creator
 * saw as a registration stuck on one progress message indefinitely.
 *
 * Generous on purpose: the slowest call the app makes is
 * `getProgramAccounts`, measured at well under a second against devnet, so
 * 15s only fires on something genuinely wrong rather than merely slow.
 *
 * Aborting is safe even mid-`sendTransaction`, for the same reason a 5xx
 * retry is: a Solana transaction is idempotent by signature.
 */
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export type FailoverOptions = {
  /** How long to route straight to the fallback after the primary fails. */
  cooldownMs?: number;
  /** Per-endpoint deadline; a hung endpoint is abandoned and the next tried. */
  timeoutMs?: number;
  /** Injectable for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof globalThis.fetch;
  /** Injectable for tests; defaults to `Date.now`. */
  now?: () => number;
};

export type FailoverStats = {
  /** Times the fallback answered a request the primary had refused. */
  failovers: number;
  /** Times the primary answered again after a cooldown had started. */
  recoveries: number;
  /** Whether traffic is currently being sent to the fallback first. */
  usingFallback: boolean;
};

/**
 * Builds the fetch. `primary` and `fallback` are full JSON-RPC URLs; the
 * returned function only ever reroutes requests aimed at `primary` and
 * passes anything else straight through untouched.
 */
export function createFailoverFetch(
  primary: string,
  /** `null` installs the deadline below with no second endpoint to fall back to. */
  fallback: string | null,
  options: FailoverOptions = {}
): { fetch: typeof globalThis.fetch; stats: () => FailoverStats } {
  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  // Read lazily rather than captured at build time so a test (or a
  // polyfill loaded after this module) sees its own global.
  const doFetch: typeof globalThis.fetch = (input, init) =>
    (options.fetchImpl ?? globalThis.fetch)(input, init);

  let fallbackUntil = 0;
  let failovers = 0;
  let recoveries = 0;

  /** Adds the per-endpoint deadline without discarding a caller's own signal. */
  const withDeadline = (init: RequestInit | undefined, ms: number): RequestInit => {
    const deadline = AbortSignal.timeout(ms);
    const caller = init?.signal;
    if (!caller) return { ...init, signal: deadline };
    // Combine when the runtime can. Where it can't, the deadline wins:
    // dropping it would restore the exact hang this exists to prevent,
    // whereas dropping the caller's signal costs only a late cancellation
    // -- and web3.js passes none here anyway.
    const signal = typeof AbortSignal.any === "function" ? AbortSignal.any([caller, deadline]) : deadline;
    return { ...init, signal };
  };

  const failoverFetch: typeof globalThis.fetch = async (input, init) => {
    // Only this app's own primary endpoint is ever rerouted. web3.js
    // passes the endpoint as a plain string (see createRpcClient); a
    // Request or URL object is something else entirely and is left alone.
    if (typeof input !== "string" || input !== primary) return doFetch(input, init);

    // A body has to survive being sent twice. web3.js sends a JSON
    // string, but a stream could not be replayed, so such a request goes
    // to the primary and takes its chances rather than being silently
    // truncated on the retry.
    const replayable = init?.body == null || typeof init.body === "string";
    if (!replayable) return doFetch(primary, init);

    // During a cooldown the fallback is tried first, but the primary is
    // still the second choice -- if both are struggling, the free one is
    // as good a bet as any, and this is also what recovers when the
    // fallback is the endpoint that's down.
    const coolingDown = fallback !== null && now() < fallbackUntil;
    const order = fallback === null ? [primary] : coolingDown ? [fallback, primary] : [primary, fallback];

    let lastResponse: Response | undefined;
    let lastError: unknown;

    for (let i = 0; i < order.length; i += 1) {
      const endpoint = order[i];
      let response: Response;
      try {
        response = await doFetch(endpoint, withDeadline(init, timeoutMs));
      } catch (err) {
        // An abort from the deadline arrives here exactly like a refused
        // connection, and is treated the same: move on to the next
        // endpoint rather than waiting on one that has stopped answering.
        lastError = err;
        continue;
      }
      if (RETRIABLE_STATUSES.has(response.status)) {
        // Keep the FIRST refusal, not the last. When everything is
        // failing, the one worth handing back is the endpoint we trusted
        // first: web3.js retries a 429 on its own but fails fast on a
        // 503, so returning the primary's 429 over the fallback's 503
        // preserves a recovery path instead of closing it.
        lastResponse ??= response;
        continue;
      }

      // Reaching the second endpoint at all is the signal: whichever one
      // just answered is the healthy one for the next little while.
      if (i > 0) {
        if (endpoint === fallback) {
          fallbackUntil = now() + cooldownMs;
          failovers += 1;
        } else {
          // The primary answered again mid-cooldown -- stop routing away
          // from it immediately instead of waiting the window out.
          fallbackUntil = 0;
          recoveries += 1;
        }
      }
      return response;
    }

    // Both endpoints refused. Hand back a real response if there is one
    // (its body is still unread) so web3.js's own rate-limit backoff gets
    // its turn; only a pair of network failures surfaces as a throw.
    if (lastResponse) return lastResponse;
    throw lastError;
  };

  return {
    fetch: failoverFetch,
    stats: () => ({ failovers, recoveries, usingFallback: now() < fallbackUntil }),
  };
}
