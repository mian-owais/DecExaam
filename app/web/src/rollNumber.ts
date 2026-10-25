import { PublicKey } from "@solana/web3.js";
import { rosterPdaFor } from "./studentKeypair";
import { searchRollLabel } from "./rollLabels";
import { normalizeStudentName } from "./studentName";
import {
  isSession,
  parseSubmissionOwner,
  submissionMemcmp,
  SUBMISSION_OWNER_SLICE,
  SUBMISSION_SESSION_OFFSET,
} from "./accountDecode";
import { connection, getAccountsInfoChunked, PROGRAM_ID, readOnlyProgram } from "./solana";
import { listSubmissionsV2 } from "./v2Instructions";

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

export function rosterPda(sessionPda: PublicKey, rollNumber: number): PublicKey {
  return rosterPdaFor(sessionPda, rollNumber, PROGRAM_ID);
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

/**
 * Maps roll number -> candidate pubkey for a **v2** session, read straight
 * off the submission accounts.
 *
 * This is the roster fan-out that the exam code makes necessary. A v1
 * student's pubkey could be recomputed from public data, which is exactly
 * the weakness; a v2 pubkey derives from a secret code the caller does not
 * (and for most call sites cannot) hold. `CandidateSubmissionV2` records
 * both `candidate` and `roll_number`, and is created at registration, so
 * the mapping is simply on chain -- no derivation, no codes, and no
 * 600k-iteration PBKDF2 per student.
 *
 * Reads only the 68 bytes that matter via `dataSlice` rather than pulling
 * whole accounts: at 120 questions each submission is ~450 bytes, and a
 * 150-student roster would otherwise move ~70 KB to learn 150 pubkeys.
 *
 * Layout (state.rs `CandidateSubmissionV2`), after the 8-byte discriminator:
 * `layout_version` u8 @8, `candidate` @9..41, `test_session` @41..73,
 * `roll_number` u32 @73..77. The filter is on `test_session`, so the slice
 * starts at 9 and runs 68 bytes to take all three.
 */
export async function listSubmissionOwners(sessionPda: PublicKey): Promise<Map<number, PublicKey>> {
  const filter = submissionMemcmp();
  const accounts = await connection.getProgramAccounts(PROGRAM_ID, {
    dataSlice: SUBMISSION_OWNER_SLICE,
    filters: [
      // Discriminator AND session: a memcmp on the session alone could
      // also match any other account type that happens to hold these 32
      // bytes at offset 41.
      { memcmp: { offset: filter.offset, bytes: filter.bytes as string } },
      { memcmp: { offset: SUBMISSION_SESSION_OFFSET, bytes: sessionPda.toBase58() } },
    ],
  });

  const owners = new Map<number, PublicKey>();
  for (const { account } of accounts) {
    const owner = parseSubmissionOwner(account.data);
    if (owner) owners.set(owner.rollNumber, owner.candidate);
  }
  return owners;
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
  // Also drops sessions from the superseded layout: they still exist as
  // accounts but this app cannot open them, so offering them would lead a
  // candidate to an exam they cannot sit.
  const live = new Set(
    unique.filter((_, i) => infos[i] !== null && isSession(infos[i]!.data)).map((p) => p.toBase58())
  );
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

/**
 * The slice of a submission the roster rollup reads. Satisfied by both a
 * decoded `CandidateSubmissionAccount` and a `SubmissionV2Row` from
 * v2Instructions.ts.
 */
export type SubmissionProgress = { locked: boolean; scored: boolean; score: number };

/** The published results root, as far as the rollup is concerned. */
export type PublishedResults = { count: number; publishedAt: number };

export type SessionRosterStats = {
  registered: number;
  /**
   * Students who actually finished -- `locked === true`, set by
   * `submit_test`. NOT the same as "has a submission account": the sponsor
   * creates every student's submission at registration, so existence says
   * nothing about whether they sat the exam.
   */
  submitted: number;
  /** Started (saved at least one answer) but hasn't locked it in yet -- mid-exam, still free to change answers. */
  inProgress: number;
  /**
   * Results published for this exam: the size of the published tree, or 0
   * before `publish_results`. There are no per-student certificate
   * accounts; a "certificate" is a proof against that root. The name is
   * kept because "Certified" is what the dashboards label it.
   */
  certificatesIssued: number;
  /** Submissions with `scored === true`. */
  scored: number;
  /** Sum of `score` over scored submissions -- raw, not a percentage. */
  scoreSum: number;
  /** Mean fraction correct (0..1) over scored submissions; null when none are scored yet. */
  averagePct: number | null;
  bestPct: number | null;
  lowestPct: number | null;
  /** When the results were published (unix seconds), or null before that. */
  lastIssuedAt: number | null;
};

/**
 * Pure reduction over already-fetched submissions -- no RPC of its own, so
 * both the single-session path below and Home's cross-session batched path
 * share it without paying for the same accounts twice.
 *
 * `submissions` holds one entry per registered student; `null` means
 * registered but never started, which keeps them counted as registered
 * (`registered` is the length) without inflating `inProgress`.
 *
 * `questionCount` is the percentage denominator
 * (`TestSession.question_count` -- a submission doesn't carry its own).
 * When it is unknown, no percentages are reported.
 */
export function reduceRosterStats(
  submissions: (SubmissionProgress | null)[],
  questionCount: number | null,
  published: PublishedResults | null = null
): SessionRosterStats {
  let submitted = 0;
  let inProgress = 0;
  let scored = 0;
  let scoreSum = 0;
  const pcts: number[] = [];

  for (const sub of submissions) {
    if (!sub) continue;
    if (sub.locked) submitted++;
    else inProgress++;
    if (sub.scored) {
      scored++;
      scoreSum += sub.score;
      if (questionCount && questionCount > 0) pcts.push(sub.score / questionCount);
    }
  }

  return {
    registered: submissions.length,
    submitted,
    inProgress,
    certificatesIssued: published?.count ?? 0,
    scored,
    scoreSum,
    averagePct: pcts.length > 0 ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null,
    bestPct: pcts.length > 0 ? Math.max(...pcts) : null,
    lowestPct: pcts.length > 0 ? Math.min(...pcts) : null,
    lastIssuedAt: published?.publishedAt ?? null,
  };
}

/**
 * Registered/submitted/published counts (plus score aggregates) for one
 * session -- the rollup the creator dashboard and session dashboard hero
 * both need.
 *
 * Submissions record their own candidate and roll number, so there is
 * nothing to derive and no roster scan to do. Reads whole accounts, unlike
 * `listSubmissionOwners` above, because the stats need `locked`, `scored`
 * and `score` and not just who owns each submission.
 */
export async function fetchSessionRosterStats(
  sessionPda: PublicKey,
  questionCount?: number,
  published: PublishedResults | null = null
): Promise<SessionRosterStats> {
  const rows = await listSubmissionsV2(connection, sessionPda, PROGRAM_ID);
  // A submission exists for every registered student from the moment they
  // are registered. Never-started rows become `null` -- "registered,
  // nothing yet".
  const submissions = rows.map((r) => (r.attempted ? r : null));
  return reduceRosterStats(submissions, questionCount ?? null, published);
}
