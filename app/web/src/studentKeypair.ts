import { Keypair, PublicKey } from "@solana/web3.js";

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
 * Duplicating these four lines in a script was the alternative, and the
 * wrong one: every student wallet that has ever held SOL is addressed by
 * this hash, so a second copy that drifts would silently audit, fund or
 * sweep the wrong accounts.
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
 * Deterministically derives a student's signing identity from
 * `sha256(sessionPda || rollNumber)` -- entering the same roll number
 * always reconstructs the same keypair, on any device, with nothing to
 * store client-side.
 *
 * Security note: the roll number is this identity's *only* credential.
 * Anyone who knows or guesses a registered roll number can derive the same
 * keypair and act as that student (submit answers, view their result).
 * That's an accepted tradeoff for a classroom testing tool, matching what
 * was asked (roll number alone, nothing else) -- a higher-stakes
 * deployment would want a second secret (e.g. a PIN issued at
 * registration) mixed into the derivation too.
 */
export async function deriveStudentKeypair(sessionPda: PublicKey, rollNumber: number): Promise<Keypair> {
  const preimage = new Uint8Array([...sessionPda.toBytes(), ...rollNumberBytes(rollNumber)]);
  const digest = await crypto.subtle.digest("SHA-256", preimage as BufferSource);
  return Keypair.fromSeed(new Uint8Array(digest));
}
