import type { AnswerKeyEntry, Question } from "./questionTypes";

/**
 * The plaintext question paper and answer key only ever exist client-side
 * (only their hashes go on-chain), so they're only known in the browser
 * that ran `initializeTestSession`. Persisted to localStorage (keyed by
 * session PDA) so navigating between pages -- or reloading -- doesn't lose
 * them; a different browser/wallet won't have this and simply can't reveal
 * the answer key (though it *can* still read the question paper once
 * unlocked, since that's uploaded in the clear -- see storage.ts).
 */
const STORAGE_KEY = "decexam:answer-keys";

/**
 * Entries are keyed by the test's session id in lowercase, so a link
 * written in mixed case finds the same entry as the route parameter.
 */
const keyOf = (sessionId: string) => sessionId.toLowerCase();

type Stored = {
  questions: Question[];
  answerKey: AnswerKeyEntry[];
  saltHex: string;
};

function readAll(): Record<string, Stored> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

export function saveAnswerKey(
  sessionId: string,
  questions: Question[],
  answerKey: AnswerKeyEntry[],
  salt: Uint8Array
): void {
  const all = readAll();
  const saltHex = Array.from(salt, (b) => b.toString(16).padStart(2, "0")).join("");
  all[keyOf(sessionId)] = { questions, answerKey, saltHex };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

export function loadAnswerKey(
  sessionId: string
): { questions: Question[]; answerKey: AnswerKeyEntry[]; salt: Uint8Array } | null {
  const entry = readAll()[keyOf(sessionId)];
  if (!entry) return null;
  const salt = new Uint8Array(entry.saltHex.length / 2);
  for (let i = 0; i < salt.length; i++) salt[i] = parseInt(entry.saltHex.slice(i * 2, i * 2 + 2), 16);
  return { questions: entry.questions, answerKey: entry.answerKey, salt };
}
