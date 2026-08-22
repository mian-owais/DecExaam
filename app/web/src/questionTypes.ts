// Mirrors programs/decexam/src/state.rs -- keep these in sync.
export const MAX_ANSWER_BYTES = 24;
export const MAX_ACCEPTED_PER_QUESTION = 2;
export const MAX_QUESTIONS = 120;

export type QuestionType = "mcq" | "trueFalse" | "blank" | "matching";

/** What a candidate sees -- prompt + options/blanks/pairs, never the answer. */
export type Question =
  | { type: "mcq"; prompt: string; options: string[] }
  | { type: "trueFalse"; prompt: string }
  | { type: "blank"; prompt: string }
  | { type: "matching"; prompt: string; left: string[]; right: string[] };

/** The teacher's accepted answer(s) for one question -- kept secret until reveal. */
export type AnswerKeyEntry =
  | { type: "mcq"; correctOptionIndex: number }
  | { type: "trueFalse"; correct: boolean }
  | { type: "blank"; accepted: string[] }
  | { type: "matching"; correctRightIndices: number[] };

/** What a candidate has selected/typed for one question while taking the test. */
export type RawAnswer =
  | { type: "mcq"; selectedOptionIndex: number }
  | { type: "trueFalse"; value: boolean }
  | { type: "blank"; text: string }
  | { type: "matching"; rightIndices: number[] };

/** A fresh question of the given type, for the test-builder's "+ add question". */
export function newQuestion(type: QuestionType): Question {
  switch (type) {
    case "mcq":
      return { type: "mcq", prompt: "", options: ["", ""] };
    case "trueFalse":
      return { type: "trueFalse", prompt: "" };
    case "blank":
      return { type: "blank", prompt: "" };
    case "matching":
      return { type: "matching", prompt: "", left: ["", ""], right: ["", ""] };
  }
}

/** A fresh, empty answer-key entry matching `question`'s type. */
export function emptyAnswerKeyEntry(question: Question): AnswerKeyEntry {
  switch (question.type) {
    case "mcq":
      return { type: "mcq", correctOptionIndex: 0 };
    case "trueFalse":
      return { type: "trueFalse", correct: true };
    case "blank":
      return { type: "blank", accepted: [""] };
    case "matching":
      return { type: "matching", correctRightIndices: question.left.map((_, i) => i) };
  }
}

/** A fresh, empty raw answer matching `question`'s type. */
export function emptyRawAnswer(question: Question): RawAnswer {
  switch (question.type) {
    case "mcq":
      return { type: "mcq", selectedOptionIndex: -1 };
    case "trueFalse":
      return { type: "trueFalse", value: true };
    case "blank":
      return { type: "blank", text: "" };
    case "matching":
      return { type: "matching", rightIndices: question.left.map(() => -1) };
  }
}
