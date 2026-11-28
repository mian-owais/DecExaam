import { isValidExamCode, normalizeExamCode } from "./examCode";

/**
 * The link a printed slip's QR encodes, and its inverse.
 *
 * ## Why the code goes in the fragment
 *
 * A scannable slip is the whole reason the code can afford to be 80 bits:
 * nobody would type sixteen characters reliably. But putting a credential
 * in a URL is normally a mistake -- query strings reach the server, land
 * in access logs, and leak through the `Referer` header to anything the
 * page then loads.
 *
 * A fragment does none of that. Browsers never transmit it: it is not in
 * the request line, not in `Referer`, and not visible to any server or
 * proxy. So `?roll=12#c=<code>` sends the roll number (public, already on
 * the roster) to the server and keeps the credential strictly in the
 * browser.
 *
 * It is still in `location.href`, and therefore in browser history, which
 * is why `consumeExamCodeFragment` strips it via `history.replaceState`
 * the moment it has been read. That is cheap and removes the one place it
 * would otherwise linger on a shared or school-owned device.
 *
 * Mirrors certificateLink.ts's conventions deliberately, including parsing
 * against an unresolvable base so a scanned value can never be mistaken
 * for somewhere to talk to.
 */

/** Never resolved or fetched -- only used so a relative URL can be parsed. */
const PARSE_BASE = "https://decexam.invalid";

/** Generous for a path plus a 16-character code; anything longer is not ours. */
const MAX_LINK_LEN = 512;

/** The fragment key. Short because it is printed into a QR, where every byte costs modules. */
const CODE_KEY = "c";

/**
 * A session id: `0x` and exactly 64 hex digits. Written out rather than
 * imported, for the same reason as in certificateLink.ts.
 */
const SESSION_ID_RE = /^0x[0-9a-fA-F]{64}$/;

/** `sessionId` is lowercase, whatever case the link was written in. */
export type ExamCodeLink = { sessionId: string; roll: string; code: string };

/**
 * The URL a slip's QR encodes.
 *
 * `displayRoll` is the human-facing label (which may be "9A-07"); the
 * take-test page already resolves that to the on-chain integer via
 * rollLabels.ts, exactly as the certificate link does.
 */
export function buildExamCodeUrl(
  origin: string,
  sessionId: string,
  displayRoll: string,
  code: string
): string {
  const normalized = normalizeExamCode(code);
  return (
    `${origin}/session/${sessionId}/take` +
    `?roll=${encodeURIComponent(displayRoll)}` +
    `#${CODE_KEY}=${encodeURIComponent(normalized)}`
  );
}

/**
 * Identifiers out of a scanned slip QR, or null if it is not one of ours.
 *
 * Like `parseCertificateLink`, this deliberately does not check the
 * origin: the code is verified by whether it derives a keypair the chain
 * accepts, so the host named in the QR carries no authority. What the
 * origin must never do is get followed, which is why only the path,
 * query and fragment are read.
 */
export function parseExamCodeLink(raw: string): ExamCodeLink | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LINK_LEN) return null;

  let url: URL;
  try {
    url = new URL(raw, PARSE_BASE);
  } catch {
    return null;
  }

  // Stops `javascript:...`, which parses perfectly well as a URL.
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  const match = /^\/session\/([^/]+)\/take\/?$/.exec(url.pathname);
  if (!match) return null;

  let sessionId: string;
  try {
    sessionId = decodeURIComponent(match[1]);
  } catch {
    // A lone "%" makes decodeURIComponent throw. That is a reject, not a crash.
    return null;
  }
  if (!SESSION_ID_RE.test(sessionId)) return null;

  const roll = url.searchParams.get("roll");
  if (!roll) return null;

  const code = readCodeFromFragment(url.hash);
  if (!code) return null;

  return { sessionId: sessionId.toLowerCase(), roll, code };
}

/** `#c=<code>` -> the normalized code, or null. */
export function readCodeFromFragment(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;

  // URLSearchParams handles `c=x&other=y` and percent-decoding, and will
  // not throw on a malformed fragment the way decodeURIComponent does.
  const value = new URLSearchParams(raw).get(CODE_KEY);
  if (!value) return null;

  const normalized = normalizeExamCode(value);
  return isValidExamCode(normalized) ? normalized : null;
}

/**
 * Reads the code out of the current URL and removes it from the address
 * bar in the same breath.
 *
 * The fragment never reached a server, but it does sit in
 * `location.href`, and therefore in the back/forward history of whatever
 * device scanned the slip -- often a shared or school-owned one. Stripping
 * it with `replaceState` keeps the navigation entry (so Back still works)
 * while dropping the credential from it.
 *
 * Returns null outside a browser, so a caller does not need to guard.
 */
export function consumeExamCodeFragment(): string | null {
  if (typeof window === "undefined" || !window.location?.hash) return null;

  const code = readCodeFromFragment(window.location.hash);
  if (!code) return null;

  try {
    const { pathname, search } = window.location;
    window.history.replaceState(null, "", `${pathname}${search}`);
  } catch {
    // Non-fatal: the code was still read, and a URL we could not rewrite
    // is a worse history entry, not a broken exam.
  }
  return code;
}
