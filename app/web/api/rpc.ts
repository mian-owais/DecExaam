import type { VercelRequest, VercelResponse } from "@vercel/node";

/**
 * A narrow JSON-RPC relay to the fallback Solana provider, so the app can
 * fail over to a paid endpoint without its API key ever reaching a browser.
 *
 * The client's failover (src/rpcFailover.ts) normally points at a provider
 * URL directly, which means the key is inlined into the public bundle --
 * every `VITE_` variable is. That was measured to be genuinely unprotected:
 * the provider's "Allowed Domains" rule saved successfully but did not
 * enforce (requests with `Origin: https://evil.example`, and with no Origin
 * at all, were served), so the key was usable by anyone who read the
 * bundle. Pointing the client at `/api/rpc` instead keeps the key in
 * `SOLANA_FALLBACK_RPC_URL`, a server-only variable with no `VITE_` prefix,
 * which Vite never inlines.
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
 * The JSON-RPC methods the app can ask for, gathered from every
 * `connection.*` call in src/ plus the ones Anchor and
 * `confirmTransaction` make on their own.
 *
 * Deny by default. This does not stop an abuser burning credits -- the
 * rate limit is what bounds that -- but it does stop the relay being used
 * as a general-purpose gateway to the provider's other APIs, which is a
 * different and larger blast radius than "reads devnet accounts".
 *
 * Adding a `connection.someNewMethod()` call to the client means adding it
 * here too, or it will work normally and fail only during a failover,
 * which is the worst time to discover it.
 */
const ALLOWED_RPC_METHODS = new Set([
  "getAccountInfo",
  "getBalance",
  "getBlockHeight",
  "getBlockTime",
  "getEpochInfo",
  "getFeeForMessage",
  "getGenesisHash",
  "getHealth",
  "getLatestBlockhash",
  "getMinimumBalanceForRentExemption",
  "getMultipleAccounts",
  "getProgramAccounts",
  "getRecentPrioritizationFees",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getSlot",
  "getTransaction",
  "getVersion",
  "isBlockhashValid",
  "sendTransaction",
  "simulateTransaction",
]);

/** Generous next to a real request (a signed transaction is ~1.6KB base64) but far below Vercel's 4.5MB. */
const MAX_BODY_BYTES = 128 * 1024;

/** web3.js batches `getMultipleAccounts` internally; this bounds one request's fan-out. */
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
  // the client's failover treats it as "fallback unavailable" and falls
  // back to the primary rather than failing the user's request.
  const upstream = process.env.SOLANA_FALLBACK_RPC_URL;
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

  const abort = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(upstream, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      signal: abort,
    });
  } catch {
    // Never surface the upstream error: its message can contain the URL,
    // and the URL carries the key this whole endpoint exists to hide.
    res.status(502).json({ error: "upstream rpc unreachable" });
    return;
  }

  const text = await upstreamResponse.text();
  // Status is passed through so the client's failover can tell a rate
  // limit (retriable, try the primary again) from a real error.
  res.status(upstreamResponse.status);
  res.setHeader("Content-Type", "application/json");
  res.send(text);
}
