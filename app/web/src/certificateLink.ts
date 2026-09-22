import { MAX_ROLL_LABEL_LEN, ROLL_LABEL_RE } from "./rollLabels";

/**
 * The certificate QR's payload: building it, and parsing it back.
 *
 * Kept deliberately pure -- no DOM, no `window`, and only a *type* import
 * chain, so it runs under a bare `tsx --test` and can be property-tested
 * without a browser or Vite's `import.meta.env`.
 *
 * `parseCertificateLink` is a security boundary. A printed QR is arbitrary
 * attacker-supplied data: anyone can print a sticker and hand it to a
 * verifier. Two rules follow, and both are enforced by callers rather
 * than here, so they are stated where they can be checked:
 *
 * 1. The parsed string must never become a navigation or an `href`. We
 *    only ever take identifiers out of it and re-verify them against the
 *    chain ourselves.
 * 2. Failures must not echo the payload back into the UI. "Scanned:
 *    verify at evil-school.example" rendered inside our own panel is a
 *    phishing surface, which is why this returns a bare null rather than
 *    a reason.
 */

/** Well beyond a real payload (~110 chars) and far under QR's ~2953-byte ceiling. */
const MAX_LINK_LEN = 512;

/** Bitcoin/Solana base58 -- no 0, O, I or l. Length bounds a 32-byte key. */
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** A plain roll number, bounded so a 10KB digit string can't reach component state. */
const NUMERIC_ROLL_RE = /^[1-9][0-9]{0,9}$/;

/**
 * Any base parses a relative path and leaves an absolute URL untouched.
 * `.invalid` is reserved by RFC 2606 and can never resolve, which matters
 * because this value must never be mistaken for somewhere we'd talk to.
 */
const PARSE_BASE = "https://decexam.invalid";

export type CertificateLink = { sessionPda: string; roll: string };

/** The URL a certificate's QR encodes. The inverse of `parseCertificateLink`. */
export function buildCertificateVerifyUrl(origin: string, sessionPda: string, displayRoll: string): string {
  return `${origin}/session/${sessionPda}/certificate?roll=${encodeURIComponent(displayRoll)}`;
}

/** Percent-decodes one path segment. A lone "%" makes decodeURIComponent throw, which is a reject, not a crash. */
function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * Identifiers out of a scanned QR, or null if it isn't one of ours.
 *
 * Deliberately does NOT check the origin. Verification re-fetches the
 * certificate account from chain, so the host named in the QR carries no
 * authority and proves nothing either way -- and ignoring it is what lets
 * a certificate printed under a staging origin, or a school's own vanity
 * domain, still verify. What the origin must never do is get followed.
 */
export function parseCertificateLink(raw: string): CertificateLink | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LINK_LEN) return null;

  let url: URL;
  try {
    url = new URL(raw, PARSE_BASE);
  } catch {
    return null;
  }

  // The check that stops `javascript:alert(1)`, which parses perfectly
  // well against a base and keeps its own scheme. Also covers data:,
  // file:, and custom app schemes.
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;

  // Split first, decode per-segment after. Decoding the whole pathname
  // up front is how an encoded "%2F" smuggles in an extra segment and
  // slips past a shape check like this one.
  const segments = url.pathname.split("/");
  if (segments.length !== 4) return null;
  if (segments[0] !== "" || segments[1] !== "session" || segments[3] !== "certificate") return null;

  const sessionPda = decodeSegment(segments[2]);
  if (sessionPda === null || !BASE58_RE.test(sessionPda)) return null;

  // searchParams percent-decodes exactly once, and correctly; decoding
  // its result again would turn a literal "%41" in a label into "A".
  const roll = url.searchParams.get("roll");
  if (roll === null || roll.length === 0 || roll.length > MAX_ROLL_LABEL_LEN) return null;
  // Either a plain roll number or a creator-assigned label, matched
  // against the same alphabet that produced it (rollLabels.ts). This is
  // what keeps control characters, bidi overrides and markup out.
  if (!NUMERIC_ROLL_RE.test(roll) && !ROLL_LABEL_RE.test(roll)) return null;

  return { sessionPda, roll };
}
