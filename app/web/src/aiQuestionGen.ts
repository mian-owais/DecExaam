import { fitsBlankAnswerLimit } from "./answerKey";
import type { Draft } from "./components/QuestionEditor";
import type { QuestionType } from "./questionTypes";

/**
 * Google's Interactions API (GA as of mid-2026, superseding the older
 * generateContent endpoint) -- a single request/response call, no
 * conversation state to manage for this use case. Model name is a single
 * constant since Gemini's flash-tier model names change periodically;
 * bump this one line if it's retired.
 */
const MODEL = "gemini-3.6-flash";
const API_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

/**
 * The Interactions API caps inline document data at 50MB, but that's the
 * *base64* size -- base64 inflates raw bytes by ~33%, and a free-tier key
 * plus a browser `fetch` call both get uncomfortable well before that limit
 * anyway (slow upload, more to go wrong). Capped well under the API's own
 * ceiling for a snappier, more reliable generate step.
 */
export const MAX_PDF_BYTES = 15 * 1024 * 1024;

export type Difficulty = "easy" | "medium" | "hard";

export type GenerateQuestionsParams = {
  apiKey: string;
  topic: string;
  difficulty: Difficulty;
  count: number;
  /** Optional -- when provided, questions are grounded in this document's actual content instead of (or in addition to) `topic`. */
  pdfFile?: File | null;
};

export type GenerateQuestionsResult = {
  drafts: Draft[];
  requested: number;
};

// Every field from every question type, all optional except the two every
// type needs ("type", "prompt") -- interpreted per-type in validateItem()
// below. A flat shape like this (rather than a JSON Schema oneOf keyed on
// "type") is deliberate: conditional/union schemas are unevenly supported
// across structured-output implementations, Gemini's included, while a
// flat object with optional fields is the one shape every provider
// reliably honors.
type RawGenerated = {
  type?: unknown;
  prompt?: unknown;
  options?: unknown;
  correctOptionIndex?: unknown;
  correct?: unknown;
  accepted?: unknown;
  left?: unknown;
  right?: unknown;
  correctRightIndices?: unknown;
};

// The schema Gemini's structured-output feature enforces on its own reply
// -- JSON Schema, lowercase type names (this is *not* the same casing as
// the older generateContent API's proto-based responseSchema). Wrapped in
// a top-level object (not a bare array) since that's the more reliably
// supported shape for structured output across providers.
//
// Every field is `required`, not just the two every type needs -- JSON
// Schema can't conditionally require a field only when e.g. `type ===
// "mcq"` without a real discriminated union (`oneOf` keyed on "type"),
// and structured-output support for that varies unevenly across
// providers including Gemini's (see the flat-shape note on RawGenerated
// above). Marking only "type"/"prompt" as required left the model free
// to skip the fields each type actually needs, and it did exactly that
// often enough that most items failed validateItem()'s per-type checks
// and got silently dropped -- "asked for 5, got 1 or 2" was that, not
// flakiness. Forcing every field to be present (even as an empty
// array/placeholder value on types that don't use it -- validateItem
// only reads the fields relevant to an item's own declared type, so
// harmless noise on the rest) actually gets the schema enforced instead
// of just suggested.
const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["mcq", "trueFalse", "blank", "matching"] },
          prompt: { type: "string" },
          options: { type: "array", items: { type: "string" } },
          correctOptionIndex: { type: "integer" },
          correct: { type: "boolean" },
          accepted: { type: "array", items: { type: "string" } },
          left: { type: "array", items: { type: "string" } },
          right: { type: "array", items: { type: "string" } },
          correctRightIndices: { type: "array", items: { type: "integer" } },
        },
        required: [
          "type",
          "prompt",
          "options",
          "correctOptionIndex",
          "correct",
          "accepted",
          "left",
          "right",
          "correctRightIndices",
        ],
      },
    },
  },
  required: ["questions"],
};

// A test should skew heavily MCQ with a light seasoning of the other
// three types, not an even split -- 70/10/10/10.
const TYPE_SHARE: { type: QuestionType; share: number }[] = [
  { type: "mcq", share: 0.7 },
  { type: "blank", share: 0.1 },
  { type: "matching", share: 0.1 },
  { type: "trueFalse", share: 0.1 },
];

const TYPE_LABEL: Record<QuestionType, string> = {
  mcq: "multiple-choice",
  trueFalse: "true/false",
  blank: "fill-in-the-blank",
  matching: "matching",
};

/**
 * Splits `total` into per-type counts matching TYPE_SHARE as closely as
 * integers allow, via the largest-remainder method: floor each share's
 * raw (fractional) count, then hand out the few leftover slots -- however
 * many `total` didn't divide evenly into -- to whichever types were
 * closest to rounding up, largest fractional part first. Simply
 * `Math.round`-ing each share independently doesn't guarantee the counts
 * sum back to `total` at all (each can round up independently); this
 * does, by construction. Giving the model exact per-type counts up front
 * is far more reliable than asking it to hit a percentage on its own.
 */
function typeCounts(total: number): { type: QuestionType; count: number }[] {
  const withRemainders = TYPE_SHARE.map(({ type, share }) => {
    const exact = total * share;
    return { type, count: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });

  let remaining = total - withRemainders.reduce((sum, t) => sum + t.count, 0);
  const byRemainderDesc = [...withRemainders].sort((a, b) => b.remainder - a.remainder);
  for (let i = 0; i < byRemainderDesc.length && remaining > 0; i++, remaining--) {
    byRemainderDesc[i].count += 1;
  }

  return withRemainders.filter((t) => t.count > 0);
}

function buildPrompt(topic: string, difficulty: Difficulty, count: number, hasPdf: boolean): string {
  const source = hasPdf
    ? topic.trim()
      ? `the attached PDF document, focusing on "${topic.trim()}"`
      : "the attached PDF document"
    : `"${topic}"`;
  const grounding = hasPdf
    ? "Base every question strictly on content actually present in the attached document -- don't invent facts it doesn't contain. "
    : "";
  const breakdown = typeCounts(count)
    .map((t) => `${t.count} ${TYPE_LABEL[t.type]}`)
    .join(", ");
  return (
    `Generate exactly ${count} quiz questions based on ${source} at ${difficulty} difficulty, with exactly this ` +
    `mix of question types: ${breakdown}. ` +
    grounding +
    `Every item needs a "type" field set to one of "mcq", "trueFalse", "blank", or "matching" (matching the exact ` +
    `counts above), plus a "prompt". Every item must also include ALL of these fields, even on a type that ` +
    `doesn't use them -- put an empty array [], empty string, false, or 0 in whichever ones don't apply to that ` +
    `item's type:\n` +
    `- "options" (mcq: exactly 4 short, distinct answer strings) and "correctOptionIndex" (mcq: 0-based index of the correct one).\n` +
    `- "correct" (trueFalse: true or false).\n` +
    `- "accepted" (blank: 1-2 short strings that count as correct for the blank -- a single word or very short ` +
    `phrase, well under 20 characters; the blank being filled in should be a term or short phrase, never something ` +
    `that needs a full sentence to answer).\n` +
    `- "left" and "right" (matching: each 3-5 short strings, same length as each other), and "correctRightIndices" ` +
    `(matching: one integer per "left" item, the index into "right" it correctly pairs with).\n` +
    `Keep prompts and options concise. Return only the structured data requested.`
  );
}

/** Chunked to avoid blowing the call-stack/argument-count limit `String.fromCharCode(...bytes)` hits on large files. */
async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Interactions API responses carry model output inside a `steps` array
 * (each step has a `type` and a `content` array of typed parts) rather
 * than a flat `output_text`-style field -- that convenience field is only
 * added by Google's own SDKs, which this app deliberately doesn't depend
 * on (plain `fetch`, no new dependency). Walks the response defensively
 * since this is a very new API surface: falls back through a couple of
 * plausible shapes before giving up, rather than assuming one exact path.
 */
function extractResponseText(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const obj = body as Record<string, unknown>;

  if (typeof obj.output_text === "string") return obj.output_text;

  const steps = obj.steps;
  if (Array.isArray(steps)) {
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i] as Record<string, unknown> | undefined;
      if (!step || step.type !== "model_output") continue;
      const content = step.content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        const p = part as Record<string, unknown>;
        if (p && p.type === "text" && typeof p.text === "string") return p.text;
      }
    }
  }

  return null;
}

function cleanStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter(Boolean);
}

/** Validates and converts one generated item into a Draft, or null if it's malformed for its declared type. */
function validateItem(raw: RawGenerated): Draft | null {
  if (typeof raw.prompt !== "string") return null;
  const prompt = raw.prompt.trim();
  if (!prompt) return null;

  switch (raw.type) {
    case "mcq": {
      const options = cleanStrings(raw.options);
      if (options.length < 2 || options.length > 6) return null;
      if (typeof raw.correctOptionIndex !== "number") return null;
      const correctOptionIndex = Math.trunc(raw.correctOptionIndex);
      if (correctOptionIndex < 0 || correctOptionIndex >= options.length) return null;
      return {
        question: { type: "mcq", prompt, options },
        answerKey: { type: "mcq", correctOptionIndex },
      };
    }

    case "trueFalse": {
      if (typeof raw.correct !== "boolean") return null;
      return {
        question: { type: "trueFalse", prompt },
        answerKey: { type: "trueFalse", correct: raw.correct },
      };
    }

    case "blank": {
      // The model is only ever asked for "short" accepted strings (see
      // buildPrompt) -- a prompt-level hint, not an enforced constraint, and
      // it sometimes returns a full phrase instead of a word. Anything that
      // won't fit on-chain (MAX_ANSWER_BYTES once normalized, see
      // fitsBlankAnswerLimit) is dropped here rather than passed through:
      // same "drop, don't coerce" rule as everywhere else in this function,
      // and it means an over-long answer never reaches CreateSession.tsx to
      // fail there instead, well after generation, with no indication of
      // which question caused it.
      const accepted = cleanStrings(raw.accepted).filter(fitsBlankAnswerLimit);
      if (accepted.length === 0) return null;
      return {
        question: { type: "blank", prompt },
        answerKey: { type: "blank", accepted },
      };
    }

    case "matching": {
      const left = cleanStrings(raw.left);
      const right = cleanStrings(raw.right);
      if (left.length < 2 || right.length < 2) return null;
      if (!Array.isArray(raw.correctRightIndices) || raw.correctRightIndices.length !== left.length) return null;
      const correctRightIndices = raw.correctRightIndices.map((n) => (typeof n === "number" ? Math.trunc(n) : NaN));
      if (correctRightIndices.some((idx) => !Number.isFinite(idx) || idx < 0 || idx >= right.length)) return null;
      return {
        question: { type: "matching", prompt, left, right },
        answerKey: { type: "matching", correctRightIndices },
      };
    }

    default:
      return null;
  }
}

/**
 * Spreads each type evenly across the sequence instead of leaving
 * same-type questions clustered together -- models tend to emit items
 * grouped by type even when the prompt asks for a mix (e.g. all 7 mcq
 * first, then the single blank/trueFalse/matching at the end), which
 * reads as separate stacked sections rather than a shuffled test.
 *
 * For each type, item i of n is given a fractional "ideal position"
 * (i + 0.5) / n in [0, 1) -- e.g. the lone item in a 1-question group
 * lands at the midpoint (0.5), the first of 7 mcq questions lands near
 * the start (~0.07), the last near the end (~0.93). Merging all items
 * across every type by that position (stable sort, so ties keep their
 * relative order) spreads each type across the full range in proportion
 * to how many of it there are, rather than leaving any type confined to
 * one contiguous block.
 */
function interleaveByType(drafts: Draft[]): Draft[] {
  const groups = new Map<QuestionType, Draft[]>();
  for (const draft of drafts) {
    const list = groups.get(draft.question.type);
    if (list) list.push(draft);
    else groups.set(draft.question.type, [draft]);
  }

  const positioned: { draft: Draft; position: number }[] = [];
  for (const group of groups.values()) {
    const n = group.length;
    group.forEach((draft, i) => positioned.push({ draft, position: (i + 0.5) / n }));
  }
  positioned.sort((a, b) => a.position - b.position);
  return positioned.map((p) => p.draft);
}

function shuffleArray<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Models have a well-documented bias toward placing an MCQ's correct
 * answer in the first slot far more often than chance would -- an
 * exploitable pattern ("always guess A"), not a cosmetic quirk. Rather
 * than trust the model to self-correct via prompt wording, this forces
 * an even split deterministically: for each group of mcq questions
 * sharing the same option count (almost always 4, per the prompt, but
 * validation allows 2-6), build a target-position list that cycles
 * 0,1,2,...,n-1,0,1,... so every slot gets used equally often (as evenly
 * as the count allows), shuffle *which question* gets which target so
 * the assignment itself isn't predictable either, then for each question
 * fully shuffle its own options (breaking any bias in the wrong answers'
 * order too) and swap the correct one into its assigned slot.
 */
function rebalanceMcqAnswerPositions(drafts: Draft[]): Draft[] {
  const byOptionCount = new Map<number, number[]>();
  drafts.forEach((draft, i) => {
    if (draft.question.type !== "mcq") return;
    const n = draft.question.options.length;
    const list = byOptionCount.get(n);
    if (list) list.push(i);
    else byOptionCount.set(n, [i]);
  });

  const result = [...drafts];
  for (const [numOptions, indices] of byOptionCount) {
    const targets = shuffleArray(indices.map((_, k) => k % numOptions));
    indices.forEach((draftIdx, k) => {
      const draft = result[draftIdx];
      if (draft.question.type !== "mcq" || draft.answerKey.type !== "mcq") return;
      const originalCorrectIndex = draft.answerKey.correctOptionIndex;

      const tagged = shuffleArray(
        draft.question.options.map((text, idx) => ({ text, correct: idx === originalCorrectIndex }))
      );
      const options = tagged.map((t) => t.text);
      const shuffledCorrectIndex = tagged.findIndex((t) => t.correct);
      const target = targets[k];
      if (shuffledCorrectIndex !== target) {
        [options[shuffledCorrectIndex], options[target]] = [options[target], options[shuffledCorrectIndex]];
      }

      result[draftIdx] = {
        question: { ...draft.question, options },
        answerKey: { ...draft.answerKey, correctOptionIndex: target },
      };
    });
  }
  return result;
}

/**
 * Same failure mode as MCQ answer position, different shape: the
 * student-facing dropdown (AnswerInput.tsx) lists `right` in whatever
 * array order the question was given, unshuffled -- so if the model
 * generates `right` already aligned with `left` (`correctRightIndices ===
 * [0, 1, 2, ...]`, i.e. "row i's dropdown answer is the i-th option"),
 * every row's correct answer is trivially "same position, top to
 * bottom," no actual matching needed. Shuffles the `right` list's display
 * order per question and recomputes `correctRightIndices` to track where
 * each originally-correct item ended up, so position no longer leaks the
 * answer.
 */
function shuffleMatchingRightOrder(drafts: Draft[]): Draft[] {
  return drafts.map((draft) => {
    if (draft.question.type !== "matching" || draft.answerKey.type !== "matching") return draft;

    const tagged = shuffleArray(draft.question.right.map((text, originalIndex) => ({ text, originalIndex })));
    const right = tagged.map((t) => t.text);
    const correctRightIndices = draft.answerKey.correctRightIndices.map((originalIndex) =>
      tagged.findIndex((t) => t.originalIndex === originalIndex)
    );

    return {
      question: { ...draft.question, right },
      answerKey: { ...draft.answerKey, correctRightIndices },
    };
  });
}

/**
 * Requests `count` questions of mixed types in a single call (never one
 * call per question -- stays well inside free-tier rate limits). Invalid
 * items are dropped, not coerced -- a silently-wrong answer key is worse
 * than one fewer question. When `pdfFile` is given, `input` becomes the
 * Interactions API's typed-parts array (text + a base64 `document` part)
 * instead of a bare string, per
 * https://ai.google.dev/gemini-api/docs/interactions/file-input-methods
 * -- the model reads the PDF's actual content (text, tables, even
 * diagrams) rather than us extracting text ourselves, so no PDF-parsing
 * library is needed client-side.
 */
export async function generateQuestionDrafts({
  apiKey,
  topic,
  difficulty,
  count,
  pdfFile,
}: GenerateQuestionsParams): Promise<GenerateQuestionsResult> {
  if (pdfFile && pdfFile.size > MAX_PDF_BYTES) {
    throw new Error(`PDF is too large (max ${Math.floor(MAX_PDF_BYTES / (1024 * 1024))}MB)`);
  }

  const promptText = buildPrompt(topic, difficulty, count, !!pdfFile);
  const input = pdfFile
    ? [
        { type: "text", text: promptText },
        { type: "document", data: await fileToBase64(pdfFile), mime_type: "application/pdf" },
      ]
    : promptText;

  const res = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      model: MODEL,
      input,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: RESPONSE_SCHEMA,
      },
    }),
  });

  if (!res.ok) {
    let message = res.statusText;
    try {
      const errBody = await res.json();
      if (errBody?.error?.message) message = errBody.error.message;
    } catch {
      // body wasn't JSON -- fall back to statusText already set above
    }
    if (res.status === 429) throw new Error("rate limited by the AI provider -- wait a moment and try again");
    throw new Error(`AI request failed: ${message}`);
  }

  const body = await res.json();
  const text = extractResponseText(body);
  if (!text) throw new Error("AI response didn't include any generated content");

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("AI response wasn't valid JSON");
  }

  const questions = (parsed as { questions?: unknown })?.questions;
  if (!Array.isArray(questions)) throw new Error("AI response was missing a questions array");

  const drafts: Draft[] = [];
  for (const item of questions as RawGenerated[]) {
    const draft = validateItem(item);
    if (draft) drafts.push(draft);
  }

  const shuffled = shuffleMatchingRightOrder(rebalanceMcqAnswerPositions(drafts));
  return { drafts: interleaveByType(shuffled), requested: count };
}
