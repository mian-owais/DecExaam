import { Keypair, PublicKey } from "@solana/web3.js";
import { searchRollLabel } from "./rollLabels";
import { normalizeStudentName } from "./studentName";
import { certificatePda, getAccountsInfoChunked, PROGRAM_ID, readOnlyProgram, submissionPda } from "./solana";
import type { CandidateSubmissionAccount, CertificateAccount } from "./hooks";

// Mirrors MAX_STUDENT_NAME_LEN in programs/decexam/src/state.rs.
export const MAX_STUDENT_NAME_LEN = 64;

/** Lowercase hex, for showing raw bytes (commitments, hashes) to a human. */
export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export type StudentRegistrationAccount = {
  testSession: PublicKey;
  rollNumber: number;
  name: string;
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



export type RollRegistrationLookup = {
  rollNumber: number;
  /** Whether this roll number is already taken in this session. */
  registered: boolean;
  /** The name it's registered under, when it is. */
  name: string | null;
};

/**
 * For each roll number, whether it is already registered in this session.
 *
 * This is what makes registration idempotent. The registration PDA is
 * seeded on `(session, roll_number)` and created with `init`, so a second
 * attempt at a roll number already taken fails the whole transaction it
 * is batched into -- taking the innocent students batched alongside it
 * down too. Checking first is what lets a partly-failed batch be retried
 * safely, and what makes "register again" skip whoever already landed.
 *
 * Existence is the answer, not the decoded contents: an account being
 * there is precisely what makes `init` fail, whether or not its bytes
 * decode. Replaces a version of this keyed on a hashed government ID,
 * which no longer exists on-chain.
 */
export async function lookupRegistrationsByRoll(
  sessionPda: PublicKey,
  rollNumbers: number[]
): Promise<RollRegistrationLookup[]> {
  if (rollNumbers.length === 0) return [];
  const infos = await getAccountsInfoChunked(rollNumbers.map((roll) => rosterPda(sessionPda, roll)));
  return rollNumbers.map((rollNumber, i) => {
    const info = infos[i];
    if (!info) return { rollNumber, registered: false, name: null };
    try {
      const decoded = readOnlyProgram.coder.accounts.decode("studentRegistration", info.data) as unknown as {
        name: string;
      };
      return { rollNumber, registered: true, name: decoded.name };
    } catch {
      return { rollNumber, registered: true, name: null };
    }
  });
}

/**
 * Confirms a candidate's identity for one session from the name and roll
 * number they log in with.
 *
 * The roll number names the registration directly -- it is the PDA seed --
 * so this is a single account read, and the name on that registration is
 * checked against what was typed as a second factor. Returns the roll
 * Says *which* half failed rather than collapsing both into one answer.
 * That used to be deliberate -- a single "no match" stopped a stranger
 * probing which government IDs were registered. With identity now being a
 * name and a sequential roll number, both already printed on the class
 * result sheet, there is nothing left to protect, and "roll 1 is
 * registered to someone else" is the difference between a candidate
 * fixing their own typo and filing a bug.
 *
 * Be clear about what this is and isn't: a roll number is sequential and
 * printed on the class result sheet, and a name is public, so this
 * identifies a candidate rather than authenticating them. It is the
 * invigilator in the room who establishes that the person sitting at the
 * desk is the person named. An earlier version asked for a government ID
 * instead, which was a weak shared secret at best and locked students out
 * constantly when it didn't match what the teacher had typed.
 */
export type StudentLoginResult =
  | { ok: true; rollNumber: number }
  /** Nothing is registered at that roll number in this session. */
  | { ok: false; reason: "no-such-roll" }
  /** That roll number exists, but under a different name. */
  | { ok: false; reason: "name-mismatch"; registeredName: string };

export async function resolveStudentLogin(
  sessionPda: PublicKey,
  name: string,
  rollNumber: number
): Promise<StudentLoginResult> {
  if (!Number.isInteger(rollNumber) || rollNumber <= 0) return { ok: false, reason: "no-such-roll" };
  // OrThrow: a failed read must not be reported to the candidate as a
  // wrong name -- see fetchRegistrationOrThrow's own doc comment.
  const reg = await fetchRegistrationOrThrow(sessionPda, rollNumber);
  if (!reg) return { ok: false, reason: "no-such-roll" };
  if (normalizeStudentName(reg.name) !== normalizeStudentName(name)) {
    return { ok: false, reason: "name-mismatch", registeredName: reg.name };
  }
  return { ok: true, rollNumber };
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
 * Finds every session a given name + roll number is registered under,
 * with no session known in advance -- what the cross-session login needs,
 * where `resolveStudentLogin` handles the case where the session is
 * already known.
 *
 * Scans every `StudentRegistration` the program owns and filters
 * client-side. A roll number is only unique *within* a session, so this
 * can legitimately return several sessions, and the caller then asks
 * which test the candidate means. There is no index to narrow it: the
 * registration PDA is seeded on `(session, roll_number)`, and a PDA can't
 * be reversed back to the session that produced it.
 *
 * `rollInput` is whatever the candidate typed, which may be a label
 * ("BC1") rather than the on-chain integer -- labels are per-session and
 * off-chain, so they can only be resolved after the name has narrowed
 * things down to a few sessions.
 */
export type StudentSessionLookup =
  | { ok: true; matches: StudentSessionMatch[] }
  /**
   * Nobody is registered under that name anywhere. Distinct from an empty
   * `matches`, which means the name exists but not at that roll number.
   */
  | { ok: false; reason: "no-such-name" }
  /** The name is registered, but not under the roll number/label typed. */
  | { ok: false; reason: "no-such-roll"; registeredRolls: string[] };

/**
 * Drops matches whose TestSession account no longer exists.
 *
 * Closing a test deletes its session account and refunds that rent, but
 * deliberately leaves every StudentRegistration behind -- see
 * close_session's own doc comment, and the warning the UI shows before
 * running it. Those orphans still match a name and roll number forever,
 * so without this a candidate is offered a list of tests they cannot
 * possibly sit, one per test their teacher has ever closed, each one
 * unnamed because the account holding the name is gone.
 *
 * One batched read, and it distinguishes properly: a `null` entry means
 * the account is genuinely gone, while a failure of the call itself
 * throws and propagates, so a bad connection can never silently empty
 * this list the way it would if the check were per-session and caught.
 */
async function dropClosedSessions(matches: StudentSessionMatch[]): Promise<StudentSessionMatch[]> {
  if (matches.length === 0) return matches;
  const unique = [...new Map(matches.map((m) => [m.sessionPda.toBase58(), m.sessionPda])).values()];
  const infos = await getAccountsInfoChunked(unique);
  const live = new Set(unique.filter((_, i) => infos[i] !== null).map((p) => p.toBase58()));
  return matches.filter((m) => live.has(m.sessionPda.toBase58()));
}

export async function findStudentSessions(name: string, rollInput: string): Promise<StudentSessionLookup> {
  const typed = rollInput.trim();
  if (!typed) return { ok: false, reason: "no-such-name" };
  const normalizedName = normalizeStudentName(name);

  const all = await readOnlyProgram.account.studentRegistration.all();
  const byName = all
    .map(({ account }) => account as unknown as StudentRegistrationAccount)
    .filter((reg) => normalizeStudentName(reg.name) === normalizedName);
  if (byName.length === 0) return { ok: false, reason: "no-such-name" };

  const asNumber = /^\d+$/.test(typed) ? Number(typed) : null;
  const numericMatches = asNumber === null ? [] : byName.filter((reg) => reg.rollNumber === asNumber);
  if (numericMatches.length > 0) {
    const live = await dropClosedSessions(
      numericMatches.map((reg) => ({ sessionPda: reg.testSession, rollNumber: reg.rollNumber }))
    );
    if (live.length > 0) return { ok: true, matches: live };
    // Everything that matched belongs to a closed test, so fall through
    // and report it the same way as no match at all.
  }

  // Not a roll number they hold, so try what they typed as a label. ONE
  // request for the label across every test, then intersect with the
  // name-matched registrations already in hand. This used to fetch each
  // candidate session's label map separately -- 22 parallel requests for
  // one real student -- with every failure swallowed into "no labels",
  // which is how a correctly-registered candidate got told no
  // registration existed. A failure here now propagates: the caller's
  // catch reports a connection problem rather than a wrong roll number.
  const labelled = await searchRollLabel(typed);
  const byTestAndRoll = new Set(labelled.map((m) => `${m.testPda}:${m.rollNumber}`));
  const matches = byName
    .filter((reg) => byTestAndRoll.has(`${reg.testSession.toBase58()}:${reg.rollNumber}`))
    .map((reg) => ({ sessionPda: reg.testSession, rollNumber: reg.rollNumber }));

  const live = await dropClosedSessions(matches);
  if (live.length > 0) return { ok: true, matches: live };

  // The name is registered somewhere, just not under what they typed.
  // Naming the roll numbers they DO hold is safe -- a roll number and a
  // name are both already printed on the class result sheet -- and it is
  // the difference between fixing a typo and filing a bug.
  const registeredRolls = [...new Set(byName.map((reg) => String(reg.rollNumber)))].sort(
    (a, b) => Number(a) - Number(b)
  );
  return { ok: false, reason: "no-such-roll", registeredRolls };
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
