/**
 * Bulk question import via CSV -- for a creator who already has an exact
 * question bank (e.g. exported from an existing Google Form, or bought
 * from a paid question-bank service) and wants those exact questions in
 * DecExam, rather than AiQuestionPanel.tsx's output. That panel's own
 * prompt literally says "Generate... don't invent facts it doesn't
 * contain" -- that's still generation, grounded or not, not verbatim
 * reuse, which is what a creator who's already paid for a question bank
 * actually needs: the wording, the distractor options, all of it, byte
 * for byte, not a rephrased equivalent.
 *
 * Feeds the exact same `Draft[]` shape AiQuestionPanel.tsx already hands
 * to CreateSession.tsx (`onGenerated: (drafts: Draft[]) => void`), so
 * everything downstream -- the review list, per-question editing,
 * removing a few before locking -- is the same UI both paths already
 * share. No AI call, no API key, no network request, nothing async.
 */
import { buildCsv, parseCsv } from "./csv";
import type { Draft } from "./components/QuestionEditor";

// Generous for realistic exam content (2-6 choices covers the overwhelming
// majority of real MCQs) while keeping the CSV a fixed, predictable width
// -- a flat file needs SOME ceiling on option columns, and raising this
// later is a one-line change if a real question bank ever needs more.
export const MAX_CSV_OPTIONS = 6;

const HEADER = ["Type", "Prompt", "Correct Answer", ...Array.from({ length: MAX_CSV_OPTIONS }, (_, i) => `Option ${i + 1}`)];

/** Header aliases accepted on upload, mirroring RegisterStudents.tsx's own NAME_HEADER_ALIASES forgiveness for a re-typed (not re-downloaded) header row. */
const TYPE_HEADER_ALIASES = ["type", "question type"];

/** What counts as "mcq" or "true/false" in the Type column -- forgiving of the handful of ways someone might reasonably type either. */
function parseType(raw: string): "mcq" | "trueFalse" | null {
  const t = raw.trim().toLowerCase().replace(/[\s/_-]+/g, "");
  if (t === "mcq" || t === "multiplechoice") return "mcq";
  if (t === "truefalse" || t === "tf" || t === "true" || t === "false") return "trueFalse";
  return null;
}

/** "True"/"False" (plus a few forgiving spellings) -> boolean, or null if unrecognized. */
function parseBoolean(raw: string): boolean | null {
  const t = raw.trim().toLowerCase();
  if (["true", "t", "yes", "y", "1"].includes(t)) return true;
  if (["false", "f", "no", "n", "0"].includes(t)) return false;
  return null;
}

/**
 * Resolves the "Correct Answer" cell against the row's own options --
 * accepts either a letter (A, B, C... matching option position) or the
 * option's exact text (case-insensitively), so a creator's export script
 * can emit whichever it already has (an index, or the graded choice's
 * literal text) without a translation step. Letter match is tried first:
 * a genuine option whose entire text happens to be a single letter (e.g.
 * a grading-scale question with options "A"/"B"/"C") is a real but rare
 * ambiguity, called out in ImportQuestionsPanel.tsx's format notes
 * rather than silently guessed at. Not in the template file itself: a
 * note row there would come back through questionsFromCsv on re-upload
 * as a skipped row with a complaint about its type.
 */
function resolveCorrectOption(correctRaw: string, options: string[]): number | null {
  const correct = correctRaw.trim();
  if (!correct) return null;
  if (correct.length === 1) {
    const letterIndex = correct.toUpperCase().charCodeAt(0) - "A".charCodeAt(0);
    if (letterIndex >= 0 && letterIndex < options.length) return letterIndex;
  }
  const byText = options.findIndex((o) => o.trim().toLowerCase() === correct.toLowerCase());
  return byText >= 0 ? byText : null;
}

/** A downloadable CSV template with the header row and one worked example of each question type -- mirrors RegisterStudents.tsx's own template-then-upload pattern. */
export function buildQuestionCsvTemplate(): string {
  return buildCsv([
    HEADER,
    ["mcq", "What is the capital of France?", "B", "London", "Paris", "Berlin", "Madrid", "", ""],
    ["trueFalse", "The sun rises in the east.", "True", "", "", "", "", "", ""],
  ]);
}

export type QuestionCsvSkip = { row: number; reason: string };

export type ParsedQuestionCsv = { drafts: Draft[]; skipped: QuestionCsvSkip[] };

/**
 * Parses an uploaded question-bank CSV into Drafts, the same shape
 * AiQuestionPanel.tsx's onGenerated callback already produces. Every
 * malformed row is skipped with a specific reason (mirroring
 * RegisterStudents.tsx's studentsFromCsv) rather than failing the whole
 * upload -- a 200-question export with 3 bad rows should still land the
 * other 197.
 */
export function questionsFromCsv(text: string): ParsedQuestionCsv {
  const rows = parseCsv(text);
  if (rows.length === 0) return { drafts: [], skipped: [] };

  const firstCell = rows[0][0]?.trim().toLowerCase();
  const dataRows = TYPE_HEADER_ALIASES.includes(firstCell) ? rows.slice(1) : rows;

  const drafts: Draft[] = [];
  const skipped: QuestionCsvSkip[] = [];

  dataRows.forEach((row, i) => {
    const rowNumber = i + 1; // 1-based, for a human-readable error -- doesn't need to match the file's own line number exactly (blank lines are already dropped by parseCsv).
    const [rawType, rawPrompt, rawCorrect, ...rawOptions] = row;
    const type = rawType?.trim();
    const prompt = rawPrompt?.trim() ?? "";
    if (!type && !prompt) return; // a genuinely blank trailing row -- not worth reporting.

    const parsedType = parseType(type ?? "");
    if (!parsedType) {
      skipped.push({ row: rowNumber, reason: `"${type || "(blank)"}" isn't a recognized type (use "mcq" or "trueFalse")` });
      return;
    }
    if (!prompt) {
      skipped.push({ row: rowNumber, reason: "missing a question prompt" });
      return;
    }

    if (parsedType === "trueFalse") {
      const correct = parseBoolean(rawCorrect ?? "");
      if (correct === null) {
        skipped.push({ row: rowNumber, reason: `"${rawCorrect || "(blank)"}" isn't "True" or "False"` });
        return;
      }
      drafts.push({ question: { type: "trueFalse", prompt }, answerKey: { type: "trueFalse", correct } });
      return;
    }

    const options = rawOptions.map((o) => o?.trim() ?? "").filter(Boolean);
    if (options.length < 2) {
      skipped.push({ row: rowNumber, reason: "needs at least 2 non-empty options" });
      return;
    }
    const correctOptionIndex = resolveCorrectOption(rawCorrect ?? "", options);
    if (correctOptionIndex === null) {
      skipped.push({
        row: rowNumber,
        reason: `"${rawCorrect || "(blank)"}" doesn't match any option's letter or text`,
      });
      return;
    }
    drafts.push({
      question: { type: "mcq", prompt, options },
      answerKey: { type: "mcq", correctOptionIndex },
    });
  });

  return { drafts, skipped };
}
