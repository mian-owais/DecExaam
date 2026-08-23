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

/** What a candidate sees -- prompt + options, never the answer. */
export type Question = { type: "mcq"; prompt: string; options: string[] } | { type: "trueFalse"; prompt: string };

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
