import { Keypair, PublicKey } from "@solana/web3.js";
import { normalizeStudentName } from "./studentName";
import { certificatePda, getAccountsInfoChunked, PROGRAM_ID, readOnlyProgram, submissionPda } from "./solana";
import type { CandidateSubmissionAccount, CertificateAccount } from "./hooks";

// Mirrors MAX_STUDENT_NAME_LEN in programs/decexam/src/state.rs.
export const MAX_STUDENT_NAME_LEN = 64;

/** Lowercase hex, e.g. for a hash-set membership check against a `cnicHash` -- promoted out of RegisterStudents.tsx, which used to keep this private, once registrationBatch.ts and CopyFromPreviousTestPanel.tsx also needed it. */
export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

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
  } catch (err) {
    // Null means "this ID is genuinely not registered here", and nothing
    // else. A bare `catch { return null }` used to fold a 429, a timeout
    // and a dropped connection into that same answer, which the exam page
    // then showed the candidate as "Name and CNIC don't match our
    // records" -- telling someone their own name is wrong because the
    // network wobbled, in the minutes they are trying to sit an exam.
    // Same distinction `fetchRegistrationOrThrow` below already makes.
    if (err instanceof Error && /does not exist|has no data/i.test(err.message)) return null;
    throw err;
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
  // OrThrow, for the same reason as above: a failed read must not be
  // reported to the candidate as a wrong name.
  const reg = await fetchRegistrationOrThrow(sessionPda, rollNumber);
  if (!reg || normalizeStudentName(reg.name) !== normalizeStudentName(name)) return null;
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

/**
 * Same fetch as `fetchRegistration`, but tells "genuinely not registered"
 * apart from "the fetch itself failed" instead of collapsing both into
 * `null` -- Anchor's own `.fetch()` throws a plain `Error("Account does
 * not exist or has no data ...")` for a real absence, which is a
 * different failure than an RPC/network error (a different message, and
 * typically a different Error subclass entirely, e.g. a fetch-level
 * TypeError). Used only by TakeTest.tsx, whose reload/offline handling
 * needs to distinguish "you aren't registered" (a real, actionable
 * message) from "we can't tell right now, you might be offline" (retry
 * once reconnected) -- `fetchRegistration`'s existing null-always
 * contract is left untouched since ResultsPage.tsx/CertificatePage.tsx/
 * resolveStudentLogin above all depend on it never rejecting.
 */
export async function fetchRegistrationOrThrow(
  sessionPda: PublicKey,
  rollNumber: number
): Promise<StudentRegistrationAccount | null> {
  try {
    const acc = await readOnlyProgram.account.studentRegistration.fetch(rosterPda(sessionPda, rollNumber));
    return acc as unknown as StudentRegistrationAccount;
  } catch (err) {
    if (err instanceof Error && /does not exist/i.test(err.message)) return null;
    throw err;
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
  const normalizedName = normalizeStudentName(name);
  const all = await readOnlyProgram.account.studentRegistration.all();
  const matches: StudentSessionMatch[] = [];
  for (const { account } of all) {
    const reg = account as unknown as StudentRegistrationAccount;
    if (normalizeStudentName(reg.name) !== normalizedName) continue;
    if (reg.cnicHash.length !== cnicHash.length || !reg.cnicHash.every((b, i) => b === cnicHash[i])) continue;
    matches.push({ sessionPda: reg.testSession, rollNumber: reg.rollNumber });
  }
  return matches;
}

export type CandidatePdas = { rollNumber: number; submission: PublicKey; certificate: PublicKey };

/** A (session, roll number) pair -- the minimal input needed to derive a student's identity anywhere in the app. */
export type AttemptRef = { sessionPda: PublicKey; rollNumber: number };
export type AttemptPdas = AttemptRef & { candidate: PublicKey; submission: PublicKey; certificate: PublicKey };

/**
 * Cross-session PDA derivation -- the one place `deriveStudentKeypair` gets
 * turned into submission/certificate addresses, so every caller in the app
 * (a single session's roster, or Home's cross-session history) shares the
 * exact same derivation path.
 *
 * Yields to the event loop every 32 items. `deriveStudentKeypair` does a
 * SHA-256 digest, an ed25519 keypair derivation, and two
 * `findProgramAddressSync` calls per item -- cheap alone, but a few
 * milliseconds each adds up: a single session's roster (the previous,
 * `Promise.all`-based caller) tops out around a few hundred students, but
 * Home's cross-session view can run this over every attempt a creator or
 * student has ever had. Without yielding, that freezes the tab instead of
 * just taking a moment.
 */
export async function derivePdasFor(refs: AttemptRef[]): Promise<AttemptPdas[]> {
  const out: AttemptPdas[] = [];
  for (let i = 0; i < refs.length; i++) {
    const { sessionPda, rollNumber } = refs[i];
    const kp = await deriveStudentKeypair(sessionPda, rollNumber);
    out.push({
      sessionPda,
      rollNumber,
      candidate: kp.publicKey,
      submission: submissionPda(sessionPda, kp.publicKey),
      certificate: certificatePda(sessionPda, kp.publicKey),
    });
    if (i % 32 === 31) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return out;
}

/**
 * Derives each registered student's submission/certificate PDA for a
 * session -- the keypair-derivation step shared by SessionDashboard's
 * finalize flow and the creator dashboard's aggregate stats, so neither
 * duplicates the other. A thin wrapper over `derivePdasFor` so there is
 * exactly one derivation path in the app, not two that could drift.
 */
export async function deriveCandidatePdas(
  sessionPda: PublicKey,
  roster: StudentRegistrationAccount[]
): Promise<CandidatePdas[]> {
  const pdas = await derivePdasFor(roster.map((entry) => ({ sessionPda, rollNumber: entry.rollNumber })));
  return pdas.map(({ rollNumber, submission, certificate }) => ({ rollNumber, submission, certificate }));
}

export type SessionRosterStats = {
  registered: number;
  /**
   * Students who actually finished -- `CandidateSubmission.locked === true`,
   * set only by `submit_test`. NOT the same as "has a CandidateSubmission
   * account": that account is created lazily on a student's very FIRST
   * saved answer (see submit_answer.rs's own doc comment), so a student who
   * has only auto-saved a draft and never clicked the final Submit button
   * already has one, long before they're actually done. Counting account
   * existence here previously showed "4 submitted" for 4 students who had
   * merely started -- this is the field that answers "how many are
   * actually finished," which is what a teacher reads "submitted" as.
   */
  submitted: number;
  /** Has a CandidateSubmission account (has saved at least one answer) but hasn't locked it in yet -- mid-exam, still free to change answers. */
  inProgress: number;
  certificatesIssued: number;
  /** Submissions with `scored === true`. */
  scored: number;
  /** Sum of `score` over scored submissions -- raw, not a percentage. */
  scoreSum: number;
  /** Mean fraction correct (0..1) over everything with a known percentage; null when nothing is scored/certified yet. */
  averagePct: number | null;
  bestPct: number | null;
  lowestPct: number | null;
  /** Newest `Certificate.issued_at` (unix seconds) -- the only absolute wall-clock timestamp this program ever writes per student. */
  lastIssuedAt: number | null;
};

/**
 * Pure reduction over already-fetched submission/certificate accounts --
 * no RPC of its own, so both the single-session path below and Home's
 * cross-session batched path can share it without paying for the same
 * accounts twice.
 *
 * `questionCount` is the percentage denominator (`TestSession.question_count`
 * -- `CandidateSubmission` doesn't carry its own, by design). When it's
 * unknown (e.g. the session account itself couldn't be fetched), each
 * `Certificate` still carries its own `questionCount` -- self-contained
 * specifically so a percentage survives even if the session that produced
 * it is gone (see `close_session`'s own doc comment on what it does and
 * doesn't clean up).
 */
export function reduceRosterStats(
  submissions: (CandidateSubmissionAccount | null)[],
  certificates: (CertificateAccount | null)[],
  questionCount: number | null
): SessionRosterStats {
  let submitted = 0;
  let inProgress = 0;
  let certificatesIssued = 0;
  let scored = 0;
  let scoreSum = 0;
  let lastIssuedAt: number | null = null;

  for (const sub of submissions) {
    if (!sub) continue;
    if (sub.locked) submitted++;
    else inProgress++;
    if (sub.scored) {
      scored++;
      scoreSum += sub.score;
    }
  }

  const pcts: number[] = [];
  if (questionCount && questionCount > 0) {
    for (const sub of submissions) {
      if (sub?.scored) pcts.push(sub.score / questionCount);
    }
  } else {
    for (const cert of certificates) {
      if (cert && cert.questionCount > 0) pcts.push(cert.score / cert.questionCount);
    }
  }

  for (const cert of certificates) {
    if (!cert) continue;
    certificatesIssued++;
    const issuedAt = cert.issuedAt.toNumber();
    if (lastIssuedAt === null || issuedAt > lastIssuedAt) lastIssuedAt = issuedAt;
  }

  return {
    registered: submissions.length,
    submitted,
    inProgress,
    certificatesIssued,
    scored,
    scoreSum,
    averagePct: pcts.length > 0 ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null,
    bestPct: pcts.length > 0 ? Math.max(...pcts) : null,
    lowestPct: pcts.length > 0 ? Math.min(...pcts) : null,
    lastIssuedAt,
  };
}

/**
 * Registered/submitted/issued-certificate counts (plus score aggregates)
 * for one session -- the read-only rollup the creator dashboard and
 * session dashboard hero both need. Only fetches `candidateSubmission` and
 * `certificate` accounts (not full submission contents).
 *
 * `questionCount` is optional so every existing call site keeps compiling
 * unchanged; pass `session.questionCount` (already in hand at every call
 * site) to light up `averagePct`/`bestPct`/`lowestPct` for free.
 */
export async function fetchSessionRosterStats(
  sessionPda: PublicKey,
  questionCount?: number,
  /**
   * An already-fetched roster, to skip the getProgramAccounts scan below.
   * SessionDashboard fetches the roster for its own table and then called
   * this, which scanned the identical set of accounts a second time on
   * every load -- and getProgramAccounts is the most expensive call the
   * app makes. Omit it and the scan happens as before.
   */
  knownRoster?: StudentRegistrationAccount[]
): Promise<SessionRosterStats> {
  const roster = knownRoster ?? (await listRegistrations(sessionPda));
  if (roster.length === 0) return reduceRosterStats([], [], questionCount ?? null);
  const candidates = await deriveCandidatePdas(sessionPda, roster);
  const [submissions, certificates] = await Promise.all([
    readOnlyProgram.account.candidateSubmission.fetchMultiple(candidates.map((c) => c.submission)),
    readOnlyProgram.account.certificate.fetchMultiple(candidates.map((c) => c.certificate)),
  ]);
  return reduceRosterStats(
    submissions as unknown as (CandidateSubmissionAccount | null)[],
    certificates as unknown as (CertificateAccount | null)[],
    questionCount ?? null
  );
}
