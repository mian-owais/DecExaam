import type { VercelRequest, VercelResponse } from "@vercel/node";

/**
 * A narrow JSON-RPC relay to the app's EVM provider, so the app can fail
 * over to a paid endpoint without its API key ever reaching a browser.
 *
 * A client pointed at a provider URL directly (VITE_EVM_RPC_URL) has that
 * URL, key included, inlined into the public bundle -- every `VITE_`
 * variable is. That was measured to be genuinely unprotected on the
 * provider this app used before: its "Allowed Domains" rule saved
 * successfully but did not enforce (requests with
 * `Origin: https://evil.example`, and with no Origin at all, were served),
 * so the key was usable by anyone who read the bundle. Pointing the client
 * at `/api/rpc` instead keeps the key in `EVM_RPC_URL`, a server-only
 * variable with no `VITE_` prefix, which Vite never inlines. It is the same
 * variable api/_evm.ts reads for the backend's own chain reads, so the two
 * cannot end up on different providers.
 *
 * Be clear about what this does and does not buy. It removes a stealable
 * credential and replaces it with a relay that anyone can call. The gain is
 * that this relay is ours: it is pinned to one upstream URL, restricted to
 * the JSON-RPC methods the app actually uses, rate limited, and can be
 * turned off by unsetting one variable -- none of which is possible for a
 * key sitting in a bundle, which can also be lifted and used anywhere else.
 *
 * It is deliberately NOT on the hot path. The browser talks to the free
 * public endpoint directly and only reaches here while that endpoint is
 * rate-limiting, so this function is idle except during the minutes it is
 * actually needed.
 */

/**
 * The JSON-RPC methods the app can ask for: what an ethers provider sends
 * for the contract reads, event queries and transactions in src/, plus the
 * ones it makes on its own to price, nonce and confirm a transaction.
 *
 * Deny by default. This does not stop an abuser burning credits -- the
 * rate limit is what bounds that -- but it does stop the relay being used
 * as a general-purpose gateway to the provider's other APIs (tracing,
 * debug, account management), which is a different and larger blast radius
 * than "reads public chain state".
 *
 * `eth_sendRawTransaction` is the one write, and it is safe to relay for
 * the reason its name gives: the transaction arrives already signed by the
 * caller's own key, so the relay can neither alter it nor originate one.
 * `eth_sendTransaction`, which asks the node to sign, is not here.
 *
 * A client call that reaches for a method outside this list works normally
 * against the public endpoint and fails only through the relay, which is
 * the worst time to discover it -- so adding one there means adding it here.
 */
const ALLOWED_RPC_METHODS = new Set([
  "eth_blockNumber",
  "eth_call",
  "eth_chainId",
  "eth_estimateGas",
  "eth_feeHistory",
  "eth_gasPrice",
  "eth_getBalance",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_getLogs",
  "eth_getTransactionByHash",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt",
  "eth_maxPriorityFeePerGas",
  "eth_sendRawTransaction",
]);

/**
 * Methods whose answer may be served to a *different* caller from cache.
 *
 * All of them return public chain state, and the cache key includes the
 * exact parameters, so one student's read can never be handed to another
 * -- their addresses differ, so their keys differ. What this does capture
 * is the read every student makes of the *same* thing: during an exam
 * every candidate polls the one session with an identical `eth_call`,
 * which without this costs one upstream call per student per tick and with
 * it costs one call per tick in total.
 *
 * Excluded on purpose, each because a stale answer does harm rather than
 * merely being old:
 *
 *   - `eth_getTransactionReceipt`, `eth_getTransactionByHash` and
 *     `eth_blockNumber`, where the caller is polling precisely for a
 *     change -- a student waiting for their own transaction to confirm
 *     must not be told "not yet" from a 5s-old answer;
 *   - `eth_getTransactionCount`, where a stale nonce makes the next
 *     transaction collide with the one before it;
 *   - `eth_estimateGas` and the three fee methods, with
 *     `eth_getBlockByNumber` alongside them because the latest block's
 *     base fee is what a wallet prices from -- an estimate made against
 *     old state is how a transaction ends up underpriced or out of gas;
 *   - `eth_sendRawTransaction`, which is not a read at all.
 */
const CACHEABLE_RPC_METHODS = new Set([
  "eth_call",
  "eth_chainId",
  "eth_getBalance",
  "eth_getCode",
  "eth_getLogs",
]);

/**
 * Short enough that nothing on screen is meaningfully staler than it
 * already would be -- the exam page polls the session every 6s, so a 5s
 * cache adds at most 5s to a number that was already up to 6s old.
 */
const CACHE_TTL_MS = 5_000;
const CACHE_MAX_ENTRIES = 500;

type CacheEntry = { expiresAt: number; status: number; text: string };

/**
 * Per-instance, like the rate limiter above: serverless functions scale
 * out and each copy gets its own memory, so this collapses N students'
 * identical reads down to one call *per warm instance*, not to one
 * globally. That is still the difference between O(students) and O(a
 * handful) of upstream calls, and it needs no shared store to get it.
 */
const cache = new Map<string, CacheEntry>();

/**
 * Requests already on their way upstream, so simultaneous identical reads
 * share one call rather than racing to fill the same cache slot. This is
 * what handles the realistic shape of the problem: thirty students whose
 * polls land in the same instant, not thirty spread politely across a tick.
 */
const inFlight = new Map<string, Promise<CacheEntry>>();

function cacheKeyFor(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { method, params } = body as { method?: unknown; params?: unknown };
  if (typeof method !== "string" || !CACHEABLE_RPC_METHODS.has(method)) return null;
  return `${method}:${JSON.stringify(params ?? null)}`;
}

/**
 * Generous next to a real request -- the largest is a signed
 * `registerStudents` transaction for a full batch, tens of KB as hex --
 * but far below Vercel's 4.5MB.
 */
const MAX_BODY_BYTES = 128 * 1024;

/**
 * ethers coalesces calls made in the same tick into one JSON-RPC batch;
 * this bounds one request's fan-out. A provider pointed here must be built
 * with `batchMaxCount` at or under this, since ethers' own default is 100.
 */
const MAX_BATCH_SIZE = 25;

/** Upstream is a paid provider -- don't hold a function open on it indefinitely. */
const UPSTREAM_TIMEOUT_MS = 15_000;

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 240;

/**
 * Best-effort per-IP rate limit.
 *
 * Honestly per-*instance*: serverless functions scale out, each with its
 * own memory, so a determined caller spread across concurrent instances
 * gets a multiple of this. It is here to stop casual abuse and a runaway
 * client loop cheaply, not to be a security boundary -- a real one needs
 * shared state, and this project has no Redis/KV. The ceiling is set well
 * above what one exam page generates (a failover burst is a handful of
 * calls per 6s poll) so a legitimate student is never the one throttled.
 */
const hits = new Map<string, number[]>();

function rateLimited(ip: string, now: number): boolean {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent = (hits.get(ip) ?? []).filter((t) => t > cutoff);
  recent.push(now);
  hits.set(ip, recent);

  // Keep the map from growing without bound on a long-lived instance.
  if (hits.size > 5_000) {
    for (const [key, times] of hits) {
      if (times[times.length - 1] <= cutoff) hits.delete(key);
    }
  }
  return recent.length > RATE_LIMIT_MAX_REQUESTS;
}

function clientIp(req: VercelRequest): string {
  const forwarded = req.headers["x-forwarded-for"];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  return first?.split(",")[0]?.trim() || "unknown";
}

/**
 * Rejects a browser on another site from using this relay.
 *
 * A script can forge `Origin`, so this is not a boundary either -- but the
 * realistic abuse of a public relay is someone's page pointing their users'
 * browsers at it, and that is exactly what this stops. Requests with no
 * `Origin` are allowed through: some clients omit it, and failing them
 * would break legitimate traffic during a failover, which is when this is
 * needed most.
 *
 * Note this endpoint sends no `Access-Control-Allow-Origin`, so even a
 * cross-origin request that got past this could not read the response.
 */
function originAllowed(req: VercelRequest): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers.host;
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}

type JsonRpcCall = { method?: unknown };

/** Every call in the payload, whether it arrived as one object or a batch. */
function callsIn(body: unknown): JsonRpcCall[] | null {
  if (Array.isArray(body)) return body.length > 0 && body.length <= MAX_BATCH_SIZE ? body : null;
  if (body && typeof body === "object") return [body as JsonRpcCall];
  return null;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // No caching anywhere: these are live chain reads and signed writes.
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }

  // Unset means the relay is simply not configured. 503 is deliberate:
  // a client failing over treats it as "fallback unavailable" and goes
  // back to the public endpoint rather than failing the user's request.
  // There is no default on purpose -- api/_evm.ts falls back to the public
  // endpoint for its own reads, but relaying browsers to an endpoint they
  // can already reach directly would add a hop and a rate limit for nothing.
  const upstream = process.env.EVM_RPC_URL;
  if (!upstream) {
    res.status(503).json({ error: "fallback rpc is not configured" });
    return;
  }

  if (!originAllowed(req)) {
    res.status(403).json({ error: "forbidden" });
    return;
  }

  if (rateLimited(clientIp(req), Date.now())) {
    res.setHeader("Retry-After", "60");
    res.status(429).json({ error: "too many requests" });
    return;
  }

  const payload = JSON.stringify(req.body ?? null);
  if (payload.length > MAX_BODY_BYTES) {
    res.status(413).json({ error: "request too large" });
    return;
  }

  const calls = callsIn(req.body);
  if (!calls) {
    res.status(400).json({ error: "expected a json-rpc request" });
    return;
  }
  for (const call of calls) {
    if (typeof call.method !== "string" || !ALLOWED_RPC_METHODS.has(call.method)) {
      // The method name is the caller's own input, so echoing it leaks
      // nothing, and a mismatch is otherwise very hard to diagnose.
      res.status(403).json({ error: `rpc method not allowed: ${String(call.method)}` });
      return;
    }
  }

  const key = cacheKeyFor(req.body);
  const now = Date.now();

  if (key) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now) {
      res.setHeader("Content-Type", "application/json");
      res.setHeader("X-Rpc-Cache", "HIT");
      res.status(hit.status).send(hit.text);
      return;
    }
  }

  const call = async (): Promise<CacheEntry> => {
    const upstreamResponse = await fetch(upstream, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    return {
      status: upstreamResponse.status,
      text: await upstreamResponse.text(),
      expiresAt: Date.now() + CACHE_TTL_MS,
    };
  };

  let entry: CacheEntry;
  try {
    if (key) {
      // Join an identical call already in flight rather than starting a
      // second one. `inFlight` is cleared in `finally` so a failure never
      // pins later callers to a rejected promise.
      const existing = inFlight.get(key);
      if (existing) {
        entry = await existing;
      } else {
        const pending = call();
        inFlight.set(key, pending);
        try {
          entry = await pending;
        } finally {
          inFlight.delete(key);
        }
      }
      // Only successful answers are cached: an error is usually transient
      // and re-serving it for 5s would multiply a blip into an outage.
      if (entry.status === 200) {
        if (cache.size >= CACHE_MAX_ENTRIES) {
          for (const [k, v] of cache) if (v.expiresAt <= now) cache.delete(k);
          if (cache.size >= CACHE_MAX_ENTRIES) cache.clear();
        }
        cache.set(key, entry);
      }
    } else {
      entry = await call();
    }
  } catch {
    // Never surface the upstream error: its message can contain the URL,
    // and the URL carries the key this whole endpoint exists to hide.
    res.status(502).json({ error: "upstream rpc unreachable" });
    return;
  }

  // Status is passed through so the client's failover can tell a rate
  // limit (retriable, try the primary again) from a real error.
  res.setHeader("Content-Type", "application/json");
  if (key) res.setHeader("X-Rpc-Cache", "MISS");
  res.status(entry.status).send(entry.text);
}
