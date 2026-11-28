/**
 * A student's EVM identity, derived from their exam code.
 *
 * The scheme is the one the Solana build's studentKeypair.ts used, with
 * the two substitutions the EVM forces:
 *
 *   salt  = sha256(DOMAIN || sessionId (32 bytes) || u32le(rollNumber))
 *   seed  = PBKDF2-SHA256(normalizeExamCode(code), salt, EXAM_KEY_ITERATIONS)
 *   key   = seed as a secp256k1 private key
 *
 * The session is its bytes32 id instead of a PDA, and the 32-byte seed is
 * a secp256k1 scalar instead of an Ed25519 seed. Everything else, and in
 * particular the exam code format and its normalization, is untouched, so
 * the printed slips and QR codes keep working.
 *
 * A distinct domain tag keeps the two schemes apart: the same code,
 * session bytes and roll number never yield the same seed on both chains.
 *
 * Node-safe (no `import.meta.env`), like the module it mirrors.
 */

import { Wallet } from "ethers";
import { EXAM_KEY_ITERATIONS, normalizeExamCode } from "../examCode";
import { sessionIdBytes } from "./encoding";

/** Frozen: changing it changes every derived address, and registrations already record the old ones. */
export const EVM_EXAM_KEY_DOMAIN = "DECEXAM_EXAM_KEY_EVM_V1";

/** Order of the secp256k1 group. A private key must be in [1, n - 1]. */
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

function u32le(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const buf = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    buf.set(p, at);
    at += p.length;
  }
  return new Uint8Array(await crypto.subtle.digest("SHA-256", buf as BufferSource));
}

function toBigInt(bytes: Uint8Array): bigint {
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  return v;
}

function hex(bytes: Uint8Array): string {
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The 32-byte private key for (session, roll, code). */
export async function deriveStudentPrivateKey(
  sessionId: string,
  rollNumber: number,
  examCode: string
): Promise<string> {
  const salt = await sha256(new TextEncoder().encode(EVM_EXAM_KEY_DOMAIN), sessionIdBytes(sessionId), u32le(rollNumber));
  const material = new TextEncoder().encode(normalizeExamCode(examCode));
  const base = await crypto.subtle.importKey("raw", material as BufferSource, "PBKDF2", false, ["deriveBits"]);
  let key: Uint8Array = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: EXAM_KEY_ITERATIONS },
      base,
      256
    )
  );
  // Not every 32-byte string is a valid scalar: zero and values at or
  // above the group order are not. The odds are about 2^-128, but a
  // derivation that can throw for one student in the universe is still a
  // derivation that can throw, so re-hash until it lands in range.
  for (;;) {
    const scalar = toBigInt(key);
    if (scalar !== 0n && scalar < SECP256K1_N) return hex(key);
    key = await sha256(key);
  }
}

/**
 * The student's signing wallet. Entering the same code for the same
 * (session, roll) reconstructs it on any device with nothing stored.
 *
 * Deliberately does not reject a malformed code: callers validate with
 * `isValidExamCode`. A wrong code derives a different wallet that is
 * registered nowhere, and the contract answers `NotRegistered`.
 */
export async function deriveStudentWallet(sessionId: string, rollNumber: number, examCode: string): Promise<Wallet> {
  return new Wallet(await deriveStudentPrivateKey(sessionId, rollNumber, examCode));
}
