import { createCipheriv, createDecipheriv, randomBytes, createHash, scryptSync } from "node:crypto";
import { normalizeId } from "../src/idFormat.js";

/**
 * ID_ENCRYPTION_KEY is any secret string (Vercel env var) -- scrypt-derives
 * a proper 32-byte AES key from it rather than requiring the operator to
 * generate/paste a key of the exact right length.
 */
function encryptionKey(): Buffer {
  const secret = process.env.ID_ENCRYPTION_KEY;
  if (!secret) throw new Error("ID_ENCRYPTION_KEY is not configured");
  return scryptSync(secret, "decexam-id-encryption", 32);
}

/** AES-256-GCM, stored as `iv:authTag:ciphertext` (all base64) in one column. */
export function encryptId(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [iv.toString("base64"), authTag.toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decryptId(stored: string): string {
  const [ivB64, tagB64, dataB64] = stored.split(":");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
}

/**
 * Normalized-and-hashed ID, used only to check for a duplicate account
 * signup with the same ID number (students table has no plaintext index to
 * query against, by design) -- never sent to the client, never the same
 * value as the on-chain cnic_hash (that one is sha256 of the normalized ID
 * alone, see rollNumber.ts; this mixes in a server-side pepper so a leaked
 * DB can't be dictionary-matched against on-chain cnic_hash values).
 */
export function idLookupHash(normalizedId: string): string {
  const pepper = process.env.ID_ENCRYPTION_KEY ?? "";
  return createHash("sha256").update(`${pepper}:${normalizedId}`).digest("hex");
}

/**
 * sha256 of the normalized ID alone (no pepper) -- must byte-for-byte match
 * rollNumber.ts's hashCnic on the frontend, since this is what actually
 * goes on-chain as StudentRegistration.cnic_hash. Computed server-side so
 * the teacher's browser can build the registerStudent instruction (see
 * api/requests/prepare-register.ts) without the plaintext ID ever leaving
 * the server -- the hash itself isn't sensitive (it's a public on-chain
 * field already), only the digits behind it are.
 */
export function onChainCnicHash(plaintextId: string): number[] {
  const digest = createHash("sha256").update(normalizeId(plaintextId)).digest();
  return Array.from(digest);
}
