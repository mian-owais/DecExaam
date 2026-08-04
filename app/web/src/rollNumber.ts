import { Keypair, PublicKey } from "@solana/web3.js";
import { PROGRAM_ID, readOnlyProgram } from "./solana";

// Mirrors MAX_STUDENT_NAME_LEN in programs/decexam/src/state.rs.
export const MAX_STUDENT_NAME_LEN = 64;

export type StudentRegistrationAccount = {
  testSession: PublicKey;
  rollNumber: number;
  name: string;
  cnicHash: number[];
};

function rollNumberBytes(rollNumber: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(rollNumber, 0);
  return buf;
}

export function rosterPda(sessionPda: PublicKey, rollNumber: number): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("roster"), sessionPda.toBuffer(), rollNumberBytes(rollNumber)],
    PROGRAM_ID
  )[0];
}

/**
 * Strips everything but letters/digits and uppercases, so "42101-1234567-1"
 * and "42101 1234567 1" (or a lowercase paste) hash identically -- the
 * point of hashing is to catch the *same* ID registering twice, which only
 * works if formatting differences don't produce different hashes.
 */
export function normalizeCnic(cnic: string): string {
  return cnic.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * sha256 of the normalized ID -- this is what goes on-chain (in
 * `StudentRegistration.cnicHash` and as the `CnicMarker` PDA seed), never
 * the raw ID itself. See `cnicStore.ts` for where the plaintext actually
 * lives (the registering browser's own localStorage, nowhere else).
 */
export async function hashCnic(cnic: string): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(normalizeCnic(cnic));
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return new Uint8Array(digest);
}

/** PDA that makes a given CNIC hash's registration unique *within this session* -- see CnicMarker in state.rs. */
export function cnicMarkerPda(sessionPda: PublicKey, cnicHash: Uint8Array | number[]): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("cnic"), sessionPda.toBuffer(), Buffer.from(cnicHash)],
    PROGRAM_ID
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

/** Fetches a roll number's registration, or null if that roll number isn't registered for this session. */
export async function fetchRegistration(
  sessionPda: PublicKey,
  rollNumber: number
): Promise<StudentRegistrationAccount | null> {
  try {
    const acc = await readOnlyProgram.account.studentRegistration.fetch(rosterPda(sessionPda, rollNumber));
    return acc as unknown as StudentRegistrationAccount;
  } catch {
    return null;
  }
}

/** Lists every student registered for a session, ordered by roll number. */
export async function listRegistrations(sessionPda: PublicKey): Promise<StudentRegistrationAccount[]> {
  const accounts = await readOnlyProgram.account.studentRegistration.all([
    { memcmp: { offset: 8, bytes: sessionPda.toBase58() } },
  ]);
  return (accounts.map((a) => a.account) as unknown as StudentRegistrationAccount[]).sort(
    (a, b) => a.rollNumber - b.rollNumber
  );
}
