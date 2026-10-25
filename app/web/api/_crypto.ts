import { createCipheriv, createDecipheriv, randomBytes, createHmac, scryptSync } from "node:crypto";

/**
 * ID_ENCRYPTION_KEY is any secret string (Vercel env var) -- scrypt-derives
 * a proper 32-byte AES key from it rather than requiring the operator to
 * generate/paste a key of the exact right length.
 */
function idSecret(): string {
  const secret = process.env.ID_ENCRYPTION_KEY;
  if (!secret) throw new Error("ID_ENCRYPTION_KEY is not configured");
  return secret;
}

function encryptionKey(): Buffer {
  return scryptSync(idSecret(), "decexam-id-encryption", 32);
}

/**
 * The lookup pepper, derived under its own scrypt label rather than being
 * the raw `ID_ENCRYPTION_KEY`.
 *
 * Reusing one secret directly as both an AES key and a hash pepper is key
 * reuse across primitives: two unrelated constructions then share a
 * single value, so a weakness or leak in either reaches the other. A
 * distinct label makes the pepper a derived key that cannot be run
 * backwards to the AES key.
 */
function lookupPepper(): Buffer {
  return scryptSync(idSecret(), "decexam-id-lookup-pepper", 32);
}

/**
 * `EXAM_CODE_ENCRYPTION_KEY`, under its own scrypt label.
 *
 * A separate variable from `ID_ENCRYPTION_KEY` on purpose. These protect
 * unrelated things with different lifetimes -- a national ID is permanent
 * personal data, an exam code is a per-exam credential -- so one should be
 * rotatable without decrypting the other, and a leak of one should not
 * reach the other.
 */
function examCodeSecret(): string {
  const secret = process.env.EXAM_CODE_ENCRYPTION_KEY;
  if (!secret) throw new Error("EXAM_CODE_ENCRYPTION_KEY is not configured");
  return secret;
}

function examCodeKey(): Buffer {
  return scryptSync(examCodeSecret(), "decexam-exam-code-encryption", 32);
}

/**
 * AES-256-GCM, stored as `iv:authTag:ciphertext` (all base64) in one
 * column. Shared rather than written twice: a second encrypted column
 * should not mean a second copy of the cipher plumbing to keep in step.
 */
function encryptWith(key: Buffer, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [iv.toString("base64"), authTag.toString("base64"), ciphertext.toString("base64")].join(":");
}

function decryptWith(key: Buffer, stored: string): string {
  const [ivB64, tagB64, dataB64] = stored.split(":");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
}

export function encryptId(plaintext: string): string {
  return encryptWith(encryptionKey(), plaintext);
}

export function decryptId(stored: string): string {
  return decryptWith(encryptionKey(), stored);
}

/**
 * Normalized-and-peppered ID digest, used only to reject a duplicate
 * account signup with the same ID number -- the students table has no
 * plaintext index to query against, by design. Never sent to a client.
 *
 * Two things were wrong here and both are fixed:
 *
 *  1. The pepper was read as `process.env.ID_ENCRYPTION_KEY ?? ""`, so an
 *     unset variable silently degraded this to a plain sha256 of the
 *     normalized ID. A 13-digit CNIC is about 2^43 of search space --
 *     hours on commodity GPU hardware, and far less given that CNIC
 *     prefixes are structured -- so the whole table became reversible
 *     with no error raised anywhere. `encryptionKey()` right above
 *     *throws* on the same missing variable, which made the inconsistency
 *     worse: encryption failed loudly while hashing failed silently and
 *     insecurely. `idSecret()` now throws for both.
 *
 *  2. `sha256(pepper + ":" + id)` is a hash of a concatenation, not a
 *     keyed MAC. HMAC is the construction that actually wants a secret
 *     key, and it sidesteps length-extension and ambiguous-separator
 *     questions rather than relying on the ":" to be unambiguous.
 *
 * Changing the construction changes every digest, so existing rows no
 * longer match: this needs a one-off backfill (decrypt
 * `id_number_encrypted`, recompute, rewrite `id_number_hash`) or the
 * duplicate check silently stops catching duplicates. See the plan's
 * Phase 4 note.
 */
export function idLookupHash(normalizedId: string): string {
  return createHmac("sha256", lookupPepper()).update(normalizedId).digest("hex");
}

/**
 * Stores a student's exam code so it can be re-read, not just checked.
 *
 * Encrypted rather than hashed, and that is forced by the design rather
 * than chosen: the code determines the candidate pubkey recorded at
 * registration (studentKeypair.ts's `deriveStudentExamKeypair`), so it
 * cannot be rotated afterwards without orphaning the student's existing
 * submission account. A hash would make a lost slip unrecoverable and the
 * student unable to sit the exam.
 *
 * The consequence is explicit: a database leak combined with a leak of
 * `EXAM_CODE_ENCRYPTION_KEY` exposes codes, and therefore the ability to
 * act as those students for those exams. That is why the key is separate
 * from `ID_ENCRYPTION_KEY`, why codes are only ever returned to the test's
 * own creator or the student they belong to, and why the salt binds each
 * code to one session (a leaked code opens nothing else).
 */
export function encryptExamCode(code: string): string {
  return encryptWith(examCodeKey(), code);
}

export function decryptExamCode(stored: string): string {
  return decryptWith(examCodeKey(), stored);
}
