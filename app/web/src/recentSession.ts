const STORAGE_KEY = "decexam:last-session";

/** `0x` + 64 hex: a session id. See evm/encoding.ts's `isSessionId`. */
const SESSION_ID_RE = /^0x[0-9a-fA-F]{64}$/;

/** Remembers the test a creator last opened, so signing in can take them straight back to it. */
export function saveRecentSession(sessionId: string): void {
  localStorage.setItem(STORAGE_KEY, sessionId.toLowerCase());
}

/**
 * The session id last saved, or null.
 *
 * Validated on the way out: a browser that used the Solana build still
 * holds a base58 address under this key, and handing that back would
 * send the creator to a route that can never resolve.
 */
export function loadRecentSession(): string | null {
  const value = localStorage.getItem(STORAGE_KEY);
  return value && SESSION_ID_RE.test(value) ? value.toLowerCase() : null;
}
