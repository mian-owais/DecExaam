import { Keypair, PublicKey } from "@solana/web3.js";
import { EXAM_KEY_DOMAIN, EXAM_KEY_ITERATIONS, normalizeExamCode } from "./examCode";

/**
 * A student's identity, and nothing else.
 *
 * Split out of rollNumber.ts so it can be imported without the rest of
 * the app: rollNumber.ts reaches solana.ts, which reaches rpcConfig.ts,
 * which reads `import.meta.env` and therefore only runs inside Vite. The
 * derivation itself needs none of that, and the offline tools that need
 * it most -- scripts/auditStudentSpend.ts, and any test -- run under
 * plain Node.
 *
 * Duplicating the derivation in a script was the alternative, and the
 * wrong one: every student wallet is addressed by it, so a second copy that
 * drifts would silently audit, fund or sweep the wrong accounts.
 */

export function rollNumberBytes(rollNumber: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(rollNumber, 0);
  return buf;
}

export function rosterPdaFor(sessionPda: PublicKey, rollNumber: number, programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("roster"), sessionPda.toBuffer(), rollNumberBytes(rollNumber)],
    programId
  )[0];
}

/**
 * The salt for `deriveStudentKeypair`:
 * `sha256(DOMAIN || sessionPda || u32le(rollNumber))`.
 *
 * Hashed rather than concatenated raw so the salt is a fixed 32 bytes
 * whatever the inputs, and domain-tagged so a code can never derive the
 * same key under some future scheme. Binding the session and roll number
 * in is what confines a leaked code to the one exam it was issued for:
 * the same code for a different session yields an unrelated wallet.
 */
async function examKeySalt(sessionPda: PublicKey, rollNumber: number): Promise<Uint8Array> {
  const preimage = new Uint8Array([
    ...new TextEncoder().encode(EXAM_KEY_DOMAIN),
    ...sessionPda.toBytes(),
    ...rollNumberBytes(rollNumber),
  ]);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", preimage as BufferSource));
}

/**
 * Derives a student's signing identity from their **exam code**.
 *
 * `PBKDF2-SHA256(code, salt, EXAM_KEY_ITERATIONS)` -> 32-byte seed ->
 * Keypair. The code is the secret; the session and roll number only scope
 * it (see `examKeySalt`). Entering the same code for the same
 * (session, roll) reconstructs the same keypair on any device with
 * nothing stored client-side.
 *
 * The session and roll number are public and enumerable, so they must
 * never be sufficient on their own: an earlier scheme derived the key from
 * `sha256(session || roll)` alone, which let anyone with a session link
 * reconstruct every student's key, submit as them and drain their wallet.
 *
 * The code is normalized first, so what a student types -- hyphens,
 * spaces, lowercase, an `O` read as `0` -- derives the same key the slip
 * printed. That normalization is part of the derivation contract:
 * changing it orphans every wallet already registered under the old
 * rules.
 *
 * Deliberately does **not** reject a malformed code. Callers validate with
 * `isValidExamCode` and show a useful message; this stays a pure function
 * of its inputs, and a wrong code simply derives a different keypair that
 * owns nothing. The chain then refuses the transaction, which is the
 * intended outcome and needs no special case here.
 */
export async function deriveStudentKeypair(
  sessionPda: PublicKey,
  rollNumber: number,
  examCode: string
): Promise<Keypair> {
  const salt = await examKeySalt(sessionPda, rollNumber);
  const material = new TextEncoder().encode(normalizeExamCode(examCode));

  const base = await crypto.subtle.importKey("raw", material as BufferSource, "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: salt as BufferSource,
      iterations: EXAM_KEY_ITERATIONS,
    },
    base,
    256
  );
  return Keypair.fromSeed(new Uint8Array(bits));
}
