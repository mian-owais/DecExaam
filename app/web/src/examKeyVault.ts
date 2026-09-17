import { Keypair, PublicKey } from "@solana/web3.js";

/**
 * Real, account-bound candidate identity, replacing the roll-number-derived
 * keypair (`rollNumber.ts`'s removed `deriveStudentKeypair`) that made a
 * candidate's identity a guessable shared secret: `sha256(session ||
 * rollNumber)` is a pure function of two public values, so anyone who
 * guessed a registered roll number could reconstruct that student's exact
 * keypair. Here, the keypair is generated once in the student's own
 * browser at join-request time; only its *encrypted* form ever reaches
 * the server (see `studentExamKeys` in db/schema.ts) -- the server can
 * store and return the envelope, but cannot decrypt it, and neither can
 * anyone who only compromises the database.
 *
 * KDF: PBKDF2-HMAC-SHA256, 600,000 iterations -- native to WebCrypto, no
 * added dependency. Argon2id is stronger against dedicated hardware, but
 * needs a WASM dependency this app doesn't otherwise carry; noted as a
 * future improvement, not a blocker.
 *
 * Cipher: AES-256-GCM. AAD binds the ciphertext to exactly the (student,
 * test) pair it was sealed for, so a ciphertext copied into a different
 * student's row (or a different test's row) fails to decrypt instead of
 * silently producing garbage.
 *
 * Recovery is deliberately absent. A forgotten passphrase means an
 * undecryptable envelope: before a teacher approves, the student simply
 * regenerates (a fresh join request); after approval, the teacher removes
 * and re-registers them (`remove_student` + a new registration), exactly
 * the existing no-show/mistake path. No server-side escrow of the
 * passphrase or the key exists, or ever should -- that would reintroduce
 * the trusted party this whole scheme exists to remove.
 */

const KDF_ITERATIONS = 600_000;
const KDF_HASH = "SHA-256";
const AES_KEY_LENGTH = 256;
const SALT_BYTES = 16;
const IV_BYTES = 12;
export const ENVELOPE_VERSION = 1;

export type ExamKeyEnvelope = {
  pubkey: string; // base58
  encryptedSecret: string; // base64 AES-GCM ciphertext (tag included, WebCrypto convention)
  iv: string; // base64, 12 bytes
  kdfSalt: string; // base64, 16 bytes
  kdfIterations: number;
  version: number;
};

function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const b of arr) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const arr = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) arr[i] = binary.charCodeAt(i);
  return arr;
}

/** Binds a ciphertext to exactly the row it's stored in -- see the module doc comment. */
function aad(studentId: string, testPda: string): Uint8Array {
  return new TextEncoder().encode(`${studentId}:${testPda}`);
}

async function deriveAesKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase) as BufferSource, "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: KDF_ITERATIONS, hash: KDF_HASH },
    material,
    { name: "AES-GCM", length: AES_KEY_LENGTH },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Generates a fresh exam keypair and seals it under `passphrase`, scoped
 * to `(studentId, testPda)`. Called once, at join-request time -- the
 * resulting envelope is what gets sent to the server (see
 * `testListingApi.ts`'s `submitJoinRequest`), never the passphrase or the
 * raw key.
 */
export async function createExamKeyEnvelope(
  passphrase: string,
  studentId: string,
  testPda: string
): Promise<{ keypair: Keypair; envelope: ExamKeyEnvelope }> {
  const keypair = Keypair.generate();
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveAesKey(passphrase, salt);

  // `secretKey` is the 64-byte ed25519 keypair (seed || pubkey) web3.js
  // uses internally; only the 32-byte seed is needed to reconstruct it
  // via `Keypair.fromSeed`, so that's the only part sealed and stored.
  const seed = keypair.secretKey.slice(0, 32);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource, additionalData: aad(studentId, testPda) as BufferSource },
    key,
    seed as BufferSource
  );

  return {
    keypair,
    envelope: {
      pubkey: keypair.publicKey.toBase58(),
      encryptedSecret: toBase64(ciphertext),
      iv: toBase64(iv),
      kdfSalt: toBase64(salt),
      kdfIterations: KDF_ITERATIONS,
      version: ENVELOPE_VERSION,
    },
  };
}

/**
 * Reconstructs a student's exam keypair from their stored envelope and
 * passphrase -- used at exam-taking time (TakeTest.tsx). Throws (rather
 * than returning null) on a wrong passphrase: AES-GCM's auth tag makes a
 * bad key detectable, not just a bad decrypt, so this fails loudly
 * instead of silently handing back a keypair that doesn't match `pubkey`.
 */
export async function unlockExamKey(
  envelope: ExamKeyEnvelope,
  passphrase: string,
  studentId: string,
  testPda: string
): Promise<Keypair> {
  const salt = fromBase64(envelope.kdfSalt);
  const iv = fromBase64(envelope.iv);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase) as BufferSource,
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  const aesKey = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: envelope.kdfIterations, hash: KDF_HASH },
    key,
    { name: "AES-GCM", length: AES_KEY_LENGTH },
    false,
    ["decrypt"]
  );

  let seed: ArrayBuffer;
  try {
    seed = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource, additionalData: aad(studentId, testPda) as BufferSource },
      aesKey,
      fromBase64(envelope.encryptedSecret) as BufferSource
    );
  } catch {
    throw new Error("Incorrect passphrase.");
  }

  const keypair = Keypair.fromSeed(new Uint8Array(seed));
  if (keypair.publicKey.toBase58() !== envelope.pubkey) {
    // Should be unreachable given AES-GCM's own auth tag already rejected
    // a wrong key above -- kept as a hard assertion, not a soft warning,
    // since silently handing back a keypair that doesn't match the
    // on-chain registration would be a far worse failure mode than
    // throwing here.
    throw new Error("Decrypted key does not match the expected pubkey.");
  }
  return keypair;
}

export function parsePublicKey(pubkey: string): PublicKey {
  return new PublicKey(pubkey);
}
