import type { RawAnswer } from "./questionTypes";

/**
 * A student's in-progress answers, persisted locally so a network outage
 * or an accidental reload never loses an edit that hasn't reached the
 * chain yet -- same localStorage-keyed-by-session-PDA idiom as
 * answerKeyStore.ts.
 *
 * Per-question timestamps, deliberately not one for the whole record:
 * CandidateSubmission already carries a real per-question `timestamps`
 * array on-chain (elapsed seconds since the exam's start_time, written by
 * every submitAnswer call), and only a like-for-like per-question
 * comparison can correctly decide, question by question, whether the
 * local edit or the last on-chain write is newer. A single whole-record
 * flag can't tell "Q5 edited offline after the last sync" apart from "Q3
 * saved on-chain after the local cache was last written" when both are
 * true at the same time, which a single scalar comparison would get
 * wrong for whichever question it wasn't measuring.
 */
const STORAGE_KEY = "decexam:exam-answers";

/**
 * Entries are keyed by the test's session id in lowercase, so a link
 * written in mixed case finds the same entry as the route parameter.
 */
const keyOf = (sessionId: string) => sessionId.toLowerCase();

type Stored = {
  rollNumber: number;
  answers: (RawAnswer | null)[];
  answerUpdatedAtMs: (number | null)[];
};

function readAll(): Record<string, Stored> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, Stored>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Storage can be unavailable (private window, quota) -- losing the
    // local cache is a downgrade to today's on-chain-only behavior, never
    // a hard failure.
  }
}

/** Persists one question's answer + the moment it was edited. `totalQuestions` sizes a fresh record on first write for this session. */
export function saveExamAnswer(
  sessionId: string,
  rollNumber: number,
  index: number,
  answer: RawAnswer,
  totalQuestions: number
): void {
  const all = readAll();
  const key = keyOf(sessionId);
  const existing = all[key];
  // A stale record from a *different* roll number (e.g. a shared/kiosk
  // browser previously used by another student on this same exam) is
  // never reused -- start fresh rather than risk mixing two students'
  // answers under one session-PDA key.
  const reusable = existing && existing.rollNumber === rollNumber;
  const answers = reusable ? [...existing.answers] : new Array(totalQuestions).fill(null);
  const answerUpdatedAtMs = reusable ? [...existing.answerUpdatedAtMs] : new Array(totalQuestions).fill(null);
  answers[index] = answer;
  answerUpdatedAtMs[index] = Date.now();
  all[key] = { rollNumber, answers, answerUpdatedAtMs };
  writeAll(all);
}

export function loadExamAnswers(sessionId: string, rollNumber: number): Stored | null {
  const entry = readAll()[keyOf(sessionId)];
  return entry && entry.rollNumber === rollNumber ? entry : null;
}

/** Called once a submission is locked -- nothing left to protect against loss once the chain has the final, immutable copy. */
export function clearExamAnswers(sessionId: string): void {
  const all = readAll();
  delete all[keyOf(sessionId)];
  writeAll(all);
}
