// Mirrors programs/decexam/src/state.rs -- keep these in sync.
export const MAX_ANSWER_BYTES = 24;
export const MAX_ACCEPTED_PER_QUESTION = 2;
export const MAX_QUESTIONS = 120;

// Fill-in-the-blank and matching were removed: both allowed long/variable-
// length free-text answers, which is exactly what forced every question's
// on-chain answer slot to reserve MAX_ANSWER_BYTES regardless of type (see
// TestSession.answer_byte_cap in state.rs). mcq/trueFalse are always
// exactly 1 byte, so restricting to just these two is what lets a session's
// answer-byte-cap actually stay at its minimum.
export type QuestionType = "mcq" | "trueFalse";

/**
 * What a candidate sees -- prompt + options, never the answer.
 *
 * `imageDataUri` is optional and only ever attaches to the prompt, not to
 * individual options -- a diagram/photo the question refers to, not a
 * per-choice picture. It's a plain base64 `data:` URI embedded directly in
 * this object rather than a separately-hosted URL: this whole `Question[]`
 * array is what gets JSON-stringified, hashed and AES-256-GCM encrypted
 * before upload (paperCrypto.ts/CreateSession.tsx), so an image living
 * inside it automatically inherits the same "opaque until reveal_content_key"
 * confidentiality every other part of the paper already has. A separately
 * -hosted image URL would instead have to go through the app's *public*,
 * unencrypted blob store (api/storage/[key].ts, used for brand logos/blog
 * images) -- fetchable by anyone who has the URL at any time, which would
 * leak part of the question before the exam unlocks. See questionImage.ts
 * for the size limits this implies.
 */
export type Question =
  | { type: "mcq"; prompt: string; options: string[]; imageDataUri?: string }
  | { type: "trueFalse"; prompt: string; imageDataUri?: string };

/** The teacher's accepted answer(s) for one question -- kept secret until reveal. */
export type AnswerKeyEntry =
  | { type: "mcq"; correctOptionIndex: number }
  | { type: "trueFalse"; correct: boolean };

/** What a candidate has selected for one question while taking the test. */
export type RawAnswer = { type: "mcq"; selectedOptionIndex: number } | { type: "trueFalse"; value: boolean };

/** A fresh question of the given type, for the test-builder's "+ add question". */
export function newQuestion(type: QuestionType): Question {
  switch (type) {
    case "mcq":
      return { type: "mcq", prompt: "", options: ["", ""] };
    case "trueFalse":
      return { type: "trueFalse", prompt: "" };
  }
}

/** A fresh, empty answer-key entry matching `question`'s type. */
export function emptyAnswerKeyEntry(question: Question): AnswerKeyEntry {
  switch (question.type) {
    case "mcq":
      return { type: "mcq", correctOptionIndex: 0 };
    case "trueFalse":
      return { type: "trueFalse", correct: true };
  }
}

/** A fresh, empty raw answer matching `question`'s type. */
export function emptyRawAnswer(question: Question): RawAnswer {
  switch (question.type) {
    case "mcq":
      return { type: "mcq", selectedOptionIndex: -1 };
    case "trueFalse":
      return { type: "trueFalse", value: true };
  }
}
