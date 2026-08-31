import { Keypair, PublicKey } from "@solana/web3.js";
import { certificatePda, getAccountsInfoChunked, PROGRAM_ID, readOnlyProgram, submissionPda } from "./solana";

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

/**
 * Looks up which roll number a CNIC hash was registered under, for a given
 * session -- the reverse direction of `fetchRegistration` (which needs the
 * roll number already). This is what lets a student log in with just their
 * name and CNIC instead of needing to already know their roll number: the
 * `CnicMarker` PDA is seeded on `(sessionPda, cnicHash)` specifically so
 * this lookup is a single direct account fetch, not a scan.
 */
export async function fetchRollNumberByCnic(sessionPda: PublicKey, cnicHash: Uint8Array): Promise<number | null> {
  try {
    const acc = await readOnlyProgram.account.cnicMarker.fetch(cnicMarkerPda(sessionPda, cnicHash));
    return (acc as unknown as { rollNumber: number }).rollNumber;
  } catch {
    return null;
  }
}

export type CnicRegistrationLookup = {
  cnicHash: Uint8Array;
  /**
   * Whether this CNIC is already registered for this session. Driven by the
   * `CnicMarker` account *existing*, not by decoding it -- an existing
   * marker means `register_student`'s `init` will fail for this CNIC no
   * matter what, so this is the authoritative "skip them" signal even in
   * the (unexpected) case where the account can't be decoded.
   */
  registered: boolean;
  /** Best-effort attribution: which roll number they hold. */
  rollNumber: number | null;
};

/**
 * Bulk version of `fetchRollNumberByCnic`: for each CNIC hash, whether it's
 * already registered for this session and under which roll number.
 *
 * This is what makes registration idempotent. `CnicMarker`'s PDA is seeded
 * on `(session, cnicHash)` and created with `init`, so a second attempt to
 * register the same person fails the *whole transaction it's batched into*
 * -- taking ~5 innocent students down with it. Previously a chunk that was
 * wrongly reported as failed (see the confirmation false-negatives fixed in
 * solana.ts) would be retried under fresh roll numbers and hit exactly that,
 * cascading on every subsequent attempt. Checking first turns "click
 * Register again" into a safe, cheap no-op for anyone already on-chain.
 *
 * One `getMultipleAccounts` per 100 students (chunked), so ~2 RPC calls for
 * a 150-student roster.
 */
export async function lookupRegistrationsByCnic(
  sessionPda: PublicKey,
  cnicHashes: Uint8Array[]
): Promise<CnicRegistrationLookup[]> {
  if (cnicHashes.length === 0) return [];
  const infos = await getAccountsInfoChunked(cnicHashes.map((hash) => cnicMarkerPda(sessionPda, hash)));
  return cnicHashes.map((cnicHash, i) => {
    const info = infos[i];
    if (!info) return { cnicHash, registered: false, rollNumber: null };
    try {
      const decoded = readOnlyProgram.coder.accounts.decode("cnicMarker", info.data) as unknown as {
        rollNumber: number;
      };
      return { cnicHash, registered: true, rollNumber: decoded.rollNumber };
    } catch {
      return { cnicHash, registered: true, rollNumber: null };
    }
  });
}

/**
 * Resolves a student's roll number from the name and CNIC they log in
 * with -- the CNIC hash finds a candidate roll number via `CnicMarker`,
 * then the name on that roll number's registration is checked against the
 * entered name, case-insensitively, as a second factor. Returns null for
 * every kind of mismatch (CNIC not registered here, or name doesn't match
 * that CNIC's registration) -- deliberately the same null either way, so a
 * wrong guess can't be used to probe which CNICs are registered for this
 * session.
 */
export async function resolveStudentLogin(sessionPda: PublicKey, name: string, cnic: string): Promise<number | null> {
  const cnicHash = await hashCnic(cnic);
  const rollNumber = await fetchRollNumberByCnic(sessionPda, cnicHash);
  if (rollNumber === null) return null;
  const reg = await fetchRegistration(sessionPda, rollNumber);
  if (!reg || reg.name.trim().toLowerCase() !== name.trim().toLowerCase()) return null;
  return rollNumber;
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

export type StudentSessionMatch = { sessionPda: PublicKey; rollNumber: number };

/**
 * Finds every session a given name+CNIC is registered under, with no
 * session already known -- unlike `resolveStudentLogin`/`fetchRollNumberByCnic`,
 * which both need the session first to derive `CnicMarker`'s PDA.
 * `CnicMarker` only exists to make a duplicate CNIC *within one session* a
 * PDA-uniqueness violation; it was never meant as a cross-session index,
 * and a PDA can't be reversed back to the seed (the session) that produced
 * it. So this scans every `StudentRegistration` on the program instead and
 * filters client-side by CNIC hash and case-insensitive name -- the only
 * way to answer "which session(s) is this person registered for" without
 * already knowing the answer. Fine at this app's scale (a testing tool
 * with, realistically, dozens to a few hundred registrations total); a
 * large multi-tenant deployment would want a real off-chain index instead
 * of scanning every registration on every login.
 */
export async function findStudentSessions(name: string, cnic: string): Promise<StudentSessionMatch[]> {
  const cnicHash = await hashCnic(cnic);
  const normalizedName = name.trim().toLowerCase();
  const all = await readOnlyProgram.account.studentRegistration.all();
  const matches: StudentSessionMatch[] = [];
  for (const { account } of all) {
    const reg = account as unknown as StudentRegistrationAccount;
    if (reg.name.trim().toLowerCase() !== normalizedName) continue;
    if (reg.cnicHash.length !== cnicHash.length || !reg.cnicHash.every((b, i) => b === cnicHash[i])) continue;
    matches.push({ sessionPda: reg.testSession, rollNumber: reg.rollNumber });
  }
  return matches;
}

export type CandidatePdas = { rollNumber: number; submission: PublicKey; certificate: PublicKey };

/**
 * Derives each registered student's submission/certificate PDA for a
 * session -- the keypair-derivation step shared by SessionDashboard's
 * finalize flow and the creator dashboard's aggregate stats, so neither
 * duplicates the other.
 */
export async function deriveCandidatePdas(
  sessionPda: PublicKey,
  roster: StudentRegistrationAccount[]
): Promise<CandidatePdas[]> {
  return Promise.all(
    roster.map(async (entry) => {
      const kp = await deriveStudentKeypair(sessionPda, entry.rollNumber);
      return {
        rollNumber: entry.rollNumber,
        submission: submissionPda(sessionPda, kp.publicKey),
        certificate: certificatePda(sessionPda, kp.publicKey),
      };
    })
  );
}

export type SessionRosterStats = { registered: number; submitted: number; certificatesIssued: number };

/**
 * Registered/submitted/issued-certificate counts for one session -- the
 * read-only rollup the creator dashboard and session dashboard hero both
 * need. Only fetches `candidateSubmission` and `certificate` accounts (not
 * full submission contents), since counting is all that's needed here.
 */
export async function fetchSessionRosterStats(sessionPda: PublicKey): Promise<SessionRosterStats> {
  const roster = await listRegistrations(sessionPda);
  if (roster.length === 0) return { registered: 0, submitted: 0, certificatesIssued: 0 };
  const candidates = await deriveCandidatePdas(sessionPda, roster);
  const [submissions, certificates] = await Promise.all([
    readOnlyProgram.account.candidateSubmission.fetchMultiple(candidates.map((c) => c.submission)),
    readOnlyProgram.account.certificate.fetchMultiple(candidates.map((c) => c.certificate)),
  ]);
  return {
    registered: roster.length,
    submitted: submissions.filter(Boolean).length,
    certificatesIssued: certificates.filter(Boolean).length,
  };
}
