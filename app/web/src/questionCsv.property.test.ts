// Property tests for questionCsv.ts's parser -- the surface a creator's
// existing question bank (their own Google Form export, a paid
// question-bank service, anything already written) arrives through when
// they don't want AiQuestionPanel.tsx's generated-not-verbatim output.
// See questionCsv.ts's own doc comment for why that distinction matters.
//
// Run with: npm test (or: npx tsx --test src/questionCsv.property.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { buildCsv } from "./csv.ts";
import { questionsFromCsv, buildQuestionCsvTemplate, MAX_CSV_OPTIONS } from "./questionCsv.ts";

// Same restricted character set csv.property.test.ts's own round-trip
// tests use (no CR/LF, no leading/trailing space) -- those are
// pre-existing, documented limitations of the shared parseCsv this module
// builds on (see csv.property.test.ts's two KNOWN BUG tests), not
// something questionCsv.ts should be blamed for or needs to work around.
const arbCell = fc
  .string({ unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 中") })
  .filter((s) => s.trim() === s && s.length > 0);

const arbOptions = fc.uniqueArray(arbCell, { minLength: 2, maxLength: MAX_CSV_OPTIONS });

// resolveCorrectOption() deliberately tries a bare-letter match (A, B, C...)
// before falling back to exact option text -- documented in
// questionCsv.ts's own comment as a real, rare, intentional ambiguity for
// a question whose options genuinely ARE single letters. The "exact text"
// round-trip test below isn't exercising that ambiguity, so it needs
// options that can't accidentally BE a bare letter themselves (an option
// "B" at some other position than the one letter "B" would point to would
// make that test fail against correct, documented behavior, not a bug).
const arbOptionsNoLetters = fc.uniqueArray(
  arbCell.filter((s) => !/^[A-Za-z]$/.test(s)),
  { minLength: 2, maxLength: MAX_CSV_OPTIONS }
);

test("questionsFromCsv never throws for any string input", () => {
  fc.assert(fc.property(fc.string(), (text) => assert.doesNotThrow(() => questionsFromCsv(text))));
});

test("mcq round-trips when the correct answer is given as a letter, for every option position", () => {
  fc.assert(
    fc.property(arbCell, arbOptions, fc.nat(), (prompt, options, seed) => {
      const correctIndex = seed % options.length;
      const letter = String.fromCharCode("A".charCodeAt(0) + correctIndex);
      const csv = buildCsv([["mcq", prompt, letter, ...options]]);
      const { drafts, skipped } = questionsFromCsv(csv);
      assert.deepEqual(skipped, []);
      assert.equal(drafts.length, 1);
      assert.deepEqual(drafts[0], {
        question: { type: "mcq", prompt, options },
        answerKey: { type: "mcq", correctOptionIndex: correctIndex },
      });
    })
  );
});

test("mcq round-trips when the correct answer is given as the option's exact text", () => {
  fc.assert(
    fc.property(arbCell, arbOptionsNoLetters, fc.nat(), (prompt, options, seed) => {
      const correctIndex = seed % options.length;
      const csv = buildCsv([["mcq", prompt, options[correctIndex], ...options]]);
      const { drafts, skipped } = questionsFromCsv(csv);
      assert.deepEqual(skipped, []);
      assert.equal(drafts.length, 1);
      assert.deepEqual(drafts[0], {
        question: { type: "mcq", prompt, options },
        answerKey: { type: "mcq", correctOptionIndex: correctIndex },
      });
    })
  );
});

test("trueFalse round-trips for both values, case-insensitively", () => {
  fc.assert(
    fc.property(arbCell, fc.boolean(), fc.constantFrom("True", "TRUE", "true", "False", "FALSE", "false"), (prompt, correct, label) => {
      const wantsTrue = label.toLowerCase() === "true";
      const csv = buildCsv([["trueFalse", prompt, label]]);
      const { drafts, skipped } = questionsFromCsv(csv);
      assert.deepEqual(skipped, []);
      assert.equal(drafts.length, 1);
      assert.deepEqual(drafts[0], {
        question: { type: "trueFalse", prompt },
        answerKey: { type: "trueFalse", correct: wantsTrue },
      });
      void correct; // only `label` drives the expected outcome; `correct` just varies test input shape.
    })
  );
});

test("an mcq row with fewer than 2 non-empty options is skipped, not silently accepted", () => {
  fc.assert(
    fc.property(arbCell, fc.array(arbCell, { maxLength: 1 }), (prompt, options) => {
      const csv = buildCsv([["mcq", prompt, "A", ...options]]);
      const { drafts, skipped } = questionsFromCsv(csv);
      assert.equal(drafts.length, 0);
      assert.equal(skipped.length, 1);
    })
  );
});

test("an unrecognized type is skipped with a reason, never silently coerced to mcq or trueFalse", () => {
  fc.assert(
    fc.property(
      arbCell.filter((s) => !["mcq", "multiplechoice", "truefalse", "tf", "true", "false"].includes(s.toLowerCase().replace(/[\s/_-]+/g, ""))),
      arbCell,
      (badType, prompt) => {
        const csv = buildCsv([[badType, prompt, "A", "x", "y"]]);
        const { drafts, skipped } = questionsFromCsv(csv);
        assert.equal(drafts.length, 0);
        assert.equal(skipped.length, 1);
      }
    )
  );
});

test("the downloaded template itself parses back with nothing skipped", () => {
  const { drafts, skipped } = questionsFromCsv(buildQuestionCsvTemplate());
  assert.deepEqual(skipped, []);
  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].question.type, "mcq");
  assert.equal(drafts[1].question.type, "trueFalse");
});
