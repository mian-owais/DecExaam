/**
 * OAuth PKCE for OpenRouter, run entirely in the browser.
 *
 * Why PKCE and not a server-side code exchange: `app/web/api/` sits at
 * exactly 12 functions, which is the Vercel Hobby cap, so a callback
 * endpoint would have to displace something. PKCE exists precisely so a
 * public client can do this without a secret, and OpenRouter requires no
 * client registration -- the callback URL is passed per request -- so the
 * whole flow fits client-side with no new function and nothing to deploy.
 *
 * SECURITY: the key this flow returns is a credential. It is stored the
 * same way the pasted Gemini key already is (localStorage, this origin
 * only) and must never be logged, rendered, or put in a URL.
 */

const AUTH_URL = "https://openrouter.ai/auth";
const KEYS_URL = "https://openrouter.ai/api/v1/auth/keys";

/** Where the popup/redirect comes back to. Must be a real route -- see App.tsx. */
export const CALLBACK_PATH = "/auth/callback";

const PENDING_KEY = "decexam:ai-oauth";

/**
 * OpenRouter expires an authorization code after 10 minutes, so there is
 * no reason to keep the verifier longer than that.
 */
const PENDING_TTL_MS = 10 * 60 * 1000;

type PendingAuth = {
  verifier: string;
  /**
   * CSRF binding. OpenRouter's flow has no `state` parameter, so we put a
   * random nonce in our own callback URL's query and require the value
   * that comes back to match the one we stored. Without it, any page
   * could hand this origin an authorization code of its choosing.
   */
  nonce: string;
  /** Path to return to when the popup was blocked and we had to redirect. */
  returnTo: string;
  /** Popup posts a result to its opener; redirect navigates back instead. */
  mode: "popup" | "redirect";
  expiresAt: number;
};

/**
 * base64url, which PKCE requires and plain `btoa` doesn't produce: `+`
 * and `/` are not URL-safe and `=` padding is not allowed in the
 * challenge. No such helper existed in this codebase before.
 */
export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 32 random bytes, the same entropy the app already uses for paper keys. */
export function createVerifier(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

/** Shorter than the verifier -- it only has to be unguessable for 10 minutes. */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

/**
 * S256: the challenge is base64url(sha256(verifier)).
 *
 * Deliberately calls `crypto.subtle` directly instead of importing
 * `sha256` from chain.ts -- that module pulls in ethers and the contract
 * bindings, and this runs on a callback page that is intentionally
 * outside ChainProviders (same reasoning as errors.ts).
 *
 * `crypto.subtle` needs a secure context; dev is served over HTTPS by
 * vite-plugin-mkcert for exactly this reason.
 */
export async function createChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier) as BufferSource);
  return base64UrlEncode(new Uint8Array(digest));
}

/**
 * sessionStorage, not localStorage: the verifier is single-use and
 * scoped to this tab's flow. try/catch because storage throws outright in
 * some private-browsing modes (same guard as teacherAuth.ts).
 */
export function savePendingAuth(
  pending: Omit<PendingAuth, "expiresAt">,
  now = Date.now()
): void {
  const record: PendingAuth = { ...pending, expiresAt: now + PENDING_TTL_MS };
  try {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify(record));
  } catch {
    /* sessionStorage unavailable (private mode, etc.) -- the flow will fail with a clear message */
  }
}

/** Reads and clears the pending flow. Returns null if missing, malformed, or expired. */
export function takePendingAuth(now = Date.now()): PendingAuth | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(PENDING_KEY);
    sessionStorage.removeItem(PENDING_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as Partial<PendingAuth>;
    if (typeof parsed?.verifier !== "string" || typeof parsed?.expiresAt !== "number") return null;
    if (typeof parsed?.nonce !== "string") return null;
    if (parsed.expiresAt <= now) return null;
    return {
      verifier: parsed.verifier,
      nonce: parsed.nonce,
      returnTo: typeof parsed.returnTo === "string" ? parsed.returnTo : "/",
      mode: parsed.mode === "redirect" ? "redirect" : "popup",
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

/**
 * `${origin}/auth/callback/<nonce>` -- the nonce rides in the PATH, not a
 * query parameter.
 *
 * This is load-bearing and was got wrong once. OpenRouter redirects back
 * "with `?code=` appended" -- literally `?`, not `&`, and every example in
 * its docs uses a bare path. Give it a callback URL that already has a
 * query and you get back
 *   /auth/callback?s=<nonce>?code=<code>
 * where `s` parses as "<nonce>?code=<code>" and `code` is absent
 * entirely, so the CSRF check fails and the flow dies with a confusing
 * mismatch error. A path segment leaves the query string free for
 * OpenRouter to own.
 *
 * Safe without escaping in practice (the nonce is base64url, whose whole
 * alphabet is path-legal) but encoded anyway so the invariant doesn't
 * depend on that.
 */
export function buildCallbackUrl(origin: string, nonce: string): string {
  return `${origin}${CALLBACK_PATH}/${encodeURIComponent(nonce)}`;
}

export function buildAuthUrl(challenge: string, callbackUrl: string): string {
  const params = new URLSearchParams({
    callback_url: callbackUrl,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${AUTH_URL}?${params.toString()}`;
}

/** What the callback popup posts back to its opener. Never carries the key. */
export const AUTH_MESSAGE_SOURCE = "decexam-openrouter-auth";

export type AuthMessage = { source: typeof AUTH_MESSAGE_SOURCE; ok: boolean; message?: string };

export type StartAuthOutcome =
  /** Popup is open; watch for the message and for `popup.closed`. */
  | { status: "popup-open"; popup: Window }
  /**
   * The browser blocked the popup. Deliberately NOT auto-redirected:
   * /create holds the whole in-progress test in React state and a
   * top-level navigation would discard it, so the caller has to ask
   * first and then call again with mode "redirect".
   */
  | { status: "popup-blocked" }
  | { status: "redirecting" };

/**
 * Starts the flow: mints a verifier + nonce, stores them for the
 * callback, and opens OpenRouter's authorize page.
 */
export async function startOpenRouterAuth({
  mode,
  returnTo,
}: {
  mode: "popup" | "redirect";
  returnTo: string;
}): Promise<StartAuthOutcome> {
  const verifier = createVerifier();
  const nonce = createNonce();
  const challenge = await createChallenge(verifier);
  const authUrl = buildAuthUrl(challenge, buildCallbackUrl(window.location.origin, nonce));

  savePendingAuth({ verifier, nonce, returnTo, mode });

  if (mode === "redirect") {
    window.location.assign(authUrl);
    return { status: "redirecting" };
  }

  const popup = window.open(authUrl, "decexam-openrouter", "popup,width=520,height=760");
  if (!popup || popup.closed) return { status: "popup-blocked" };
  return { status: "popup-open", popup };
}

/**
 * Trades the one-time code for a user-scoped API key. This POST is
 * cross-origin from the browser; OpenRouter serves CORS for it, which is
 * what makes the no-backend flow possible.
 */
export async function exchangeCodeForKey(
  code: string,
  verifier: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch
): Promise<string> {
  const res = await fetchImpl(KEYS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
  });

  if (!res.ok) {
    if (res.status === 403) throw new Error("OpenRouter rejected the sign-in -- it may have expired, try again");
    throw new Error(`OpenRouter sign-in failed (${res.status})`);
  }

  const body = (await res.json().catch(() => null)) as { key?: unknown } | null;
  if (!body || typeof body.key !== "string" || !body.key) {
    throw new Error("OpenRouter sign-in returned no key");
  }
  return body.key;
}
