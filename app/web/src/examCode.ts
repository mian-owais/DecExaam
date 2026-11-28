/**
 * The per-student exam code: the credential that was missing.
 *
 * ## What it fixes
 *
 * A student's signing keypair was derived from `sha256(sessionPda ||
 * rollNumber)`, both of which are public. Worse than guessable: the roster
 * is world-readable via `getProgramAccounts` and roll numbers are
 * sequential from 1, so anyone holding a session link could enumerate
 * every student, reconstruct their private key, submit answers as them,
 * and drain their funded exam wallet. Mixing a per-student secret into the
 * derivation is what closes that.
 *
 * ## Why it is this long
 *
 * 80 bits, which is far more than a memorable PIN, and the reason is an
 * **offline oracle**. `CandidateSubmission` publishes each student's
 * `candidate` pubkey, so an attacker can test a guessed code locally --
 * derive, compare, repeat -- with no network and no rate limit to slow
 * them down. A 6-digit PIN is 20 bits and falls in seconds; even 40 bits
 * falls in hours on one GPU. At 80 bits, 10^12 guesses a second needs
 * ~38,000 years.
 *
 * That makes it too long to type comfortably, which is why it is designed
 * to be *scanned*: the printed slip carries a QR code, and
 * `qrDecode.ts`'s `decodeQrFromImage` lets a student photograph it. Typing
 * stays possible as the fallback, hence Crockford base32 below.
 *
 * ## Why Crockford base32
 *
 * Its alphabet excludes I, L, O and U. The first three are the characters
 * people confuse with 1 and 0 when reading handwriting or a photocopy, and
 * `normalizeExamCode` maps those confusions back rather than rejecting
 * them -- a student reading "I" where the slip says "1" still gets in. U
 * is excluded so a random code cannot spell something unfortunate on a
 * sheet handed to a classroom.
 *
 * ## Node-safe on purpose
 *
 * No Vite-only imports (no `import.meta.env`), for the same reason
 * `evm/studentWallet.ts` takes the session id as an argument: the teacher-side
 * scripts and the tests run under plain Node, and a second drifting copy
 * of this encoding would hand students codes that derive the wrong wallet.
 */

/** Crockford base32: 32 symbols, no I/L/O/U. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** 10 bytes = 80 bits = exactly 16 base32 characters, with no padding. */
export const EXAM_CODE_BYTES = 10;
export const EXAM_CODE_LENGTH = 16;

/** Display grouping: `XXXX-XXXX-XXXX-XXXX`. */
const GROUP = 4;

/**
 * A fresh code. 80 bits from the platform CSPRNG.
 *
 * Returns the normalized (ungrouped) form. Use `formatExamCode` for
 * anything a human reads.
 */
export function generateExamCode(): string {
  const bytes = new Uint8Array(EXAM_CODE_BYTES);
  crypto.getRandomValues(bytes);
  return encodeBase32(bytes);
}

/** 10 bytes -> 16 symbols, 5 bits at a time, most-significant first. */
function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/**
 * Canonicalizes whatever a student typed or pasted.
 *
 * Uppercases, drops everything that is not alphanumeric (so the display
 * hyphens, spaces and stray punctuation all vanish), then folds the
 * Crockford confusables: `I`/`L` to `1`, `O` to `0`. Total and never
 * throws -- validation is `isValidExamCode`'s job, so a caller can
 * normalize first and report a single clear error.
 */
export function normalizeExamCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
}

/** Whether a normalized code could be real: right length, in-alphabet. */
export function isValidExamCode(raw: string): boolean {
  const normalized = normalizeExamCode(raw);
  if (normalized.length !== EXAM_CODE_LENGTH) return false;
  return [...normalized].every((c) => ALPHABET.includes(c));
}

/** `XXXX-XXXX-XXXX-XXXX`, for a slip or an input field. */
export function formatExamCode(raw: string): string {
  const normalized = normalizeExamCode(raw);
  const groups: string[] = [];
  for (let i = 0; i < normalized.length; i += GROUP) {
    groups.push(normalized.slice(i, i + GROUP));
  }
  return groups.join("-");
}

/**
 * Domain tag for the key-derivation salt. Changing it invalidates every
 * code ever issued, because the derived wallet address changes with it --
 * and a student's registration already recorded the old address, so there
 * is no recovery. Treat as frozen.
 */
export const EXAM_KEY_DOMAIN = "DECEXAM_EXAM_KEY_V1";

/**
 * PBKDF2 iteration count.
 *
 * Belt and braces rather than the real defence: at 80 bits of entropy the
 * search space alone is already out of reach, and no KDF saves a code
 * that leaks. What this buys is margin if an operator ever shortens the
 * code, or issues one from a weak source. 600k is roughly double OWASP's
 * 2023 PBKDF2-SHA256 floor.
 *
 * What it costs, measured (4-core desktop, Node's WebCrypto): about 0.6 s
 * per derivation. A student pays that once, entering their code. A teacher
 * registering a class pays it per student, and the batch derives them in
 * parallel across cores: 30 students ~9 s, 100 ~25 s, 150 ~31 s. That is
 * tolerable for a one-off action, and deriveBits runs off the main thread
 * so the page stays responsive -- but it is not "a few hundred
 * milliseconds", which an earlier version of this comment claimed (off by
 * about 2x). A slow phone will be several times worse per student.
 *
 * If that becomes a problem, lower the count rather than drop the KDF: at
 * 80 bits the search space alone is already out of reach, so iterations
 * are margin, not the defence.
 *
 * Changing it changes every derived address -- same caveat as the domain
 * tag above.
 */
export const EXAM_KEY_ITERATIONS = 600_000;
