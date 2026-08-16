/**
 * Client-side confidentiality for the question paper: AES-256-GCM via
 * Web Crypto. The generated key never leaves the browser except through
 * `reveal_content_key` once the session is unlocked (see paperKeyStore.ts
 * and SessionDashboard.tsx) -- the ciphertext this produces is what
 * actually gets uploaded to storage.ts, so it's safe to serve to anyone at
 * any time; only someone holding the key can read it.
 */

const IV_BYTES = 12; // standard AES-GCM nonce size

async function importAesKey(keyBytes: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", keyBytes as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Generates a random key and encrypts `plaintext`, returning the key and a
 * self-contained ciphertext blob (random IV prepended). */
export async function encryptPaper(plaintext: Uint8Array): Promise<{ key: Uint8Array; ciphertext: Uint8Array }> {
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await importAesKey(keyBytes);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, plaintext as BufferSource);
  const ciphertext = new Uint8Array(iv.length + encrypted.byteLength);
  ciphertext.set(iv, 0);
  ciphertext.set(new Uint8Array(encrypted), iv.length);
  return { key: keyBytes, ciphertext };
}

/** Inverse of `encryptPaper` -- splits the IV back off the blob and decrypts. */
export async function decryptPaper(ciphertext: Uint8Array, keyBytes: Uint8Array): Promise<Uint8Array> {
  const iv = ciphertext.slice(0, IV_BYTES);
  const body = ciphertext.slice(IV_BYTES);
  const key = await importAesKey(keyBytes);
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, body as BufferSource);
  return new Uint8Array(decrypted);
}
