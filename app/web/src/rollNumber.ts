/**
 * Who is registered for a test, and under which roll number.
 *
 * Every lookup here was a `getProgramAccounts` scan or a PDA fetch on
 * Solana. On the contract they are views:
 *
 *   one student by roll     getCandidateByRoll(sessionId, roll)
 *   a whole class           getRoster(sessionId, offset, limit), paged
 *   "which tests am I in?"  findRegistrations(roll, offset, limit), paged
 *
 * A registration and a paper are one record now, so a roster row also
 * says whether the student has submitted and what they scored.
 *
 * Vite-only (reads through chain.ts's shared contract handle).
 */

import { readExam } from "./chain";
import { fetchRoster } from "./evm/batching";
import { isSessionId } from "./evm/encoding";
import { listSubmissions } from "./examInstructions";
import { isLocalDev } from "./localDev";
import { searchRollLabel, type RollLabelMatch } from "./rollLabels";
import { toCandidateAccount, toRosterRow } from "./sessionShape";
import { normalizeStudentName } from "./studentName";

/** Mirrors `MAX_STUDENT_NAME_LEN` in the contract: a longer name reverts with `NameTooLong`. Counted in UTF-8 bytes. */
export const MAX_STUDENT_NAME_LEN = 64;

/** A student's place on a test's roster. */
export type StudentRegistrationAccount = {
  /** Lowercase session id of the test. */
  sessionId: string;
  rollNumber: number;
  name: string;
  /** Checksummed address of the wallet derived from the student's exam code. */
  candidate: string;
};

export type RollRegistrationLookup = {
  rollNumber: number;
  registered: boolean;
  /** The registered name, or null when nobody holds the roll number. */
  name: string | null;
};

/** Above this many roll numbers it is cheaper to read the whole roster once than to ask for each. */
const ROSTER_READ_THRESHOLD = 20;

/**
 * For each roll number given, whether it is registered and under what
 * name. This is how a registration batch learns what actually landed,
 * rather than trusting what it believes it sent.
 */
export async function lookupRegistrationsByRoll(
  sessionId: string,
  rollNumbers: number[]
): Promise<RollRegistrationLookup[]> {
  if (rollNumbers.length === 0) return [];
  if (rollNumbers.length > ROSTER_READ_THRESHOLD) {
    const byRoll = new Map((await listRegistrations(sessionId)).map((r) => [r.rollNumber, r.name]));
    return rollNumbers.map((rollNumber) => ({
      rollNumber,
      registered: byRoll.has(rollNumber),
      name: byRoll.get(rollNumber) ?? null,
    }));
  }
  // Issued together, so ethers sends them as one JSON-RPC batch.
  const views = await Promise.all(rollNumbers.map((roll) => readExam.getCandidateByRoll(sessionId, roll)));
  return rollNumbers.map((rollNumber, i) => ({
    rollNumber,
    registered: views[i].exists,
    name: views[i].exists ? views[i].name : null,
  }));
}

export type StudentLoginResult =
  | { ok: true; rollNumber: number }
  | { ok: false; reason: "no-such-roll" }
  | { ok: false; reason: "name-mismatch"; registeredName: string };

/**
 * Checks a student's name against the roll number they typed for one
 * test. Names are compared after `normalizeStudentName`, so case and
 * spacing do not lock anyone out. Throws only if the chain cannot be
 * read.
 */
export async function resolveStudentLogin(
  sessionId: string,
  name: string,
  rollNumber: number
): Promise<StudentLoginResult> {
  if (!Number.isInteger(rollNumber) || rollNumber <= 0) return { ok: false, reason: "no-such-roll" };
  const reg = await fetchRegistrationOrThrow(sessionId, rollNumber);
  if (!reg) return { ok: false, reason: "no-such-roll" };
  if (normalizeStudentName(reg.name) !== normalizeStudentName(name)) {
    return { ok: false, reason: "name-mismatch", registeredName: reg.name };
  }
  return { ok: true, rollNumber };
}

/** One student's registration, or null if nobody holds that roll number -- or the read failed. */
export async function fetchRegistration(
  sessionId: string,
  rollNumber: number
): Promise<StudentRegistrationAccount | null> {
  try {
    return await fetchRegistrationOrThrow(sessionId, rollNumber);
  } catch {
    return null;
  }
}

/**
 * As `fetchRegistration`, but a failed read throws instead of looking
 * like "not registered". Use this wherever the difference matters: an
 * exam page must not tell a registered student they are not on the list
 * because an RPC call timed out.
 */
export async function fetchRegistrationOrThrow(
  sessionId: string,
  rollNumber: number
): Promise<StudentRegistrationAccount | null> {
  const view = toCandidateAccount(await readExam.getCandidateByRoll(sessionId, rollNumber));
  if (!view) return null;
  return { sessionId: sessionId.toLowerCase(), rollNumber: view.rollNumber, name: view.name, candidate: view.candidate };
}

/** A test's whole roster, sorted by roll number. */
export async function listRegistrations(sessionId: string): Promise<StudentRegistrationAccount[]> {
  const rows = await fetchRoster(readExam, sessionId);
  const normalized = sessionId.toLowerCase();
  return rows.map((r) => {
    const row = toRosterRow(r);
    return { sessionId: normalized, rollNumber: row.rollNumber, name: row.name, candidate: row.candidate };
  });
}

/**
 * Roll number -> the address of the wallet registered under it, for a
 * whole test. The same roster read as `listRegistrations`; kept as its
 * own function because the results page wants exactly this map.
 */
export async function listSubmissionOwners(sessionId: string): Promise<Map<number, string>> {
  const owners = new Map<number, string>();
  for (const reg of await listRegistrations(sessionId)) owners.set(reg.rollNumber, reg.candidate);
  return owners;
}

export type StudentSessionMatch = { sessionId: string; rollNumber: number };

export type StudentSessionLookup =
  | { ok: true; matches: StudentSessionMatch[] }
  /** Nobody is registered under that roll number or label in any open test. */
  | { ok: false; reason: "no-such-roll" }
  /** The roll number is registered somewhere, but not under this name. */
  | { ok: false; reason: "name-mismatch" };

/** How many tests one `findRegistrations` call scans. */
const FIND_PAGE = 200;

/**
 * Every open test a student is registered for, given the name and roll
 * number they type on the login page.
 *
 * A numeric roll goes to the contract's `findRegistrations`, which walks
 * the tests in pages and returns the ones holding that roll number with
 * the name registered there; the name is then matched here. Anything
 * else is a teacher-assigned label ("CS-14"), resolved to (test, roll)
 * pairs by the label search API and confirmed against the chain, which
 * stays the authority on who is registered.
 *
 * The failure reasons changed with the chain. The Solana version scanned
 * every registration by name, so it could say "that name exists under
 * these other roll numbers". There is no by-name scan here -- and
 * listing someone's roll numbers to anyone who types their name was not
 * a kindness -- so a miss is either "no such roll" or "that roll belongs
 * to another name".
 */
export async function findStudentSessions(name: string, rollInput: string): Promise<StudentSessionLookup> {
  const typed = rollInput.trim();
  if (!typed) return { ok: false, reason: "no-such-roll" };
  const normalizedName = normalizeStudentName(name);

  let rollSeen = false;
  const matches: StudentSessionMatch[] = [];
  const add = (sessionId: string, rollNumber: number) => {
    const key = sessionId.toLowerCase();
    if (!matches.some((m) => m.sessionId === key && m.rollNumber === rollNumber)) {
      matches.push({ sessionId: key, rollNumber });
    }
  };

  // A typed "7" could be the numeric roll 7 in one test and a label for a
  // different roll in another, so both paths always run.
  const asNumber = /^\d+$/.test(typed) ? Number(typed) : null;
  if (asNumber !== null && Number.isSafeInteger(asNumber) && asNumber > 0 && asNumber <= 0xffff_ffff) {
    const total = Number(await readExam.sessionCount());
    for (let offset = 0; offset < total; offset += FIND_PAGE) {
      const [sessionIds, names] = await readExam.findRegistrations(asNumber, offset, FIND_PAGE);
      sessionIds.forEach((sessionId, i) => {
        rollSeen = true;
        if (normalizeStudentName(names[i]) === normalizedName) add(sessionId, asNumber);
      });
    }
  }

  let labelled: RollLabelMatch[];
  try {
    const found: unknown = await searchRollLabel(typed);
    // A response that is not JSON (the dev server answers an unknown
    // /api path with index.html) comes back as undefined, not as a throw.
    if (!Array.isArray(found)) throw new Error("the roll-label search did not return a list");
    labelled = found as RollLabelMatch[];
  } catch (err) {
    // Local development has no API to ask. Anywhere else a failed search
    // must surface: "not found" would be a wrong answer, not a missing one.
    if (!isLocalDev) throw err;
    labelled = [];
  }
  const candidates = labelled.filter((m) => isSessionId(m.testPda));
  const views = await Promise.all(candidates.map((m) => readExam.getCandidateByRoll(m.testPda, m.rollNumber)));
  candidates.forEach((m, i) => {
    if (!views[i].exists) return;
    rollSeen = true;
    if (normalizeStudentName(views[i].name) === normalizedName) add(m.testPda, m.rollNumber);
  });

  if (matches.length > 0) return { ok: true, matches };
  return { ok: false, reason: rollSeen ? "name-mismatch" : "no-such-roll" };
}

/* ------------------------------------------------------------------ */
/* Roster stats                                                        */
/* ------------------------------------------------------------------ */

export type SubmissionProgress = { locked: boolean; scored: boolean; score: number };

/** A session's published result set: how many students are in the tree, and when it was published. */
export type PublishedResults = { count: number; publishedAt: number };

export type SessionRosterStats = {
  registered: number;
  submitted: number;
  inProgress: number;
  /** Students with a provable certificate: the published leaf count, or 0 before publication. */
  certificatesIssued: number;
  scored: number;
  scoreSum: number;
  averagePct: number | null;
  bestPct: number | null;
  lowestPct: number | null;
  /** When results were published (Unix seconds), or null. */
  lastIssuedAt: number | null;
};

/**
 * Folds a roster's papers into the dashboard's headline numbers. Pure.
 *
 * `submissions[i]` is a student's paper, or null for a registered student
 * who has not started. `registered` is therefore the array's length.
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
 * The headline numbers for one test, from a single roster read. A student
 * who has not answered anything counts as registered but neither
 * submitted nor in progress.
 */
export async function fetchSessionRosterStats(
  sessionId: string,
  questionCount?: number,
  published: PublishedResults | null = null
): Promise<SessionRosterStats> {
  const rows = await listSubmissions(readExam, sessionId);
  const submissions = rows.map((r) => (r.attempted ? r : null));
  return reduceRosterStats(submissions, questionCount ?? null, published);
}
