// Property-based / fuzz tests for answerKey.ts's canonicalization logic --
// the values these functions produce feed `answer_key_commitment` on-chain
// (see initialize_test_session), so a bug here is a bug in what the exam
// platform considers a "correct answer" or a "matching commitment".
//
// Run with: node --test src/answerKey.property.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  answersPerInstruction,
  bytesEqual,
  canonicalizeAnswer,
  canonicalizeAnswerKeyEntry,
  chunkAnswerEntries,
  computeAnswerByteCap,
  isCorrect,
} from "./answerKey.ts";
import {
  MAX_ANSWER_BYTES,
  MAX_QUESTIONS,
  type AnswerKeyEntry,
  type Question,
  type RawAnswer,
} from "./questionTypes.ts";

const mcqEntry = (correctOptionIndex: number): AnswerKeyEntry => ({ type: "mcq", correctOptionIndex });
const tfEntry = (correct: boolean): AnswerKeyEntry => ({ type: "trueFalse", correct });
const mcqAnswer = (selectedOptionIndex: number): RawAnswer => ({ type: "mcq", selectedOptionIndex });
const tfAnswer = (value: boolean): RawAnswer => ({ type: "trueFalse", value });

// correctOptionIndex/selectedOptionIndex are typed `number` with no
// declared range -- QuestionEditor.tsx/CreateSession.tsx keep them within
// [0, options.length) in practice, but nothing in this file enforces that,
// so the arbitrary intentionally covers the full byte range the on-chain
// side would actually see once canonicalized, not just "small" indices.
const arbEntry: fc.Arbitrary<AnswerKeyEntry> = fc.oneof(
  fc.integer({ min: 0, max: 255 }).map(mcqEntry),
  fc.boolean().map(tfEntry)
);
const arbRawAnswer: fc.Arbitrary<RawAnswer> = fc.oneof(
  fc.integer({ min: 0, max: 255 }).map(mcqAnswer),
  fc.boolean().map(tfAnswer)
);

test("canonicalizeAnswerKeyEntry always returns exactly one 1-byte accepted variant", () => {
  fc.assert(
    fc.property(arbEntry, (entry) => {
      const variants = canonicalizeAnswerKeyEntry(entry);
      assert.equal(variants.length, 1);
      assert.equal(variants[0].length, 1);
    })
  );
});

test("canonicalizeAnswer output never exceeds MAX_ANSWER_BYTES", () => {
  fc.assert(fc.property(arbRawAnswer, (raw) => assert.ok(canonicalizeAnswer(raw).length <= MAX_ANSWER_BYTES)));
});

test("isCorrect never throws for any well-typed (entry, raw) combination", () => {
  fc.assert(
    fc.property(arbEntry, arbRawAnswer, (entry, raw) => {
      const question: Question =
        entry.type === "mcq" ? { type: "mcq", prompt: "", options: [] } : { type: "trueFalse", prompt: "" };
      assert.doesNotThrow(() => isCorrect(question, entry, raw));
    })
  );
});

test("computeAnswerByteCap is always within [1, MAX_ANSWER_BYTES]", () => {
  fc.assert(
    fc.property(fc.array(arbEntry, { maxLength: 50 }), (entries) => {
      const cap = computeAnswerByteCap(entries);
      assert.ok(cap >= 1 && cap <= MAX_ANSWER_BYTES, `cap ${cap} out of range for ${entries.length} entries`);
    })
  );
});

test("a correct answer is recognized regardless of which byte-identical option index it was phrased as", () => {
  // mcq canonicalizes to exactly one byte, so this is really testing that
  // isCorrect agrees with bytesEqual on the values canonicalizeAnswer
  // actually produces -- a same-index answer must always be "correct".
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 255 }), (idx) => {
      const question: Question = { type: "mcq", prompt: "", options: [] };
      assert.ok(isCorrect(question, mcqEntry(idx), mcqAnswer(idx)));
    })
  );
});

// --- KNOWN BUGS -------------------------------------------------------
//
// The two tests below are deliberate, wired-in regression cases for real
// bugs found by reading answerKey.ts, not hypothetical future ones. They
// are EXPECTED TO FAIL right now -- that failure is this file's proof of
// wiring (see the plan's Verification section): if these two tests pass
// instead of failing, something else is wrong (wrong function under test,
// or the underlying bug was already fixed), and that should be
// investigated before trusting anything else in this file.

test("distinguishable correctOptionIndex values never canonicalize to the same byte (KNOWN BUG)", () => {
  // new Uint8Array([n]) truncates `n` via JS's ToUint8 semantics, which
  // never throws -- it silently wraps modulo 256. correctOptionIndex has
  // no declared range and nothing in canonicalizeAnswerKeyEntry validates
  // one, so two distinguishable indices 256 apart collide into the exact
  // same on-chain commitment byte.
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 255 }), fc.integer({ min: 1, max: 10 }), (base, k) => {
      const a = canonicalizeAnswerKeyEntry(mcqEntry(base))[0];
      const b = canonicalizeAnswerKeyEntry(mcqEntry(base + 256 * k))[0];
      assert.ok(!bytesEqual(a, b), `${base} and ${base + 256 * k} both canonicalize to byte ${a[0]}`);
    })
  );
});

test("an unrecognized entry.type throws instead of silently returning undefined (KNOWN BUG)", () => {
  // Neither switch in canonicalizeAnswer/canonicalizeAnswerKeyEntry has a
  // `default` arm. TypeScript accepts this because AnswerKeyEntry/RawAnswer
  // are exhaustive *today* -- but data that never passed through the
  // compiler (legacy localStorage written before "blank"/"matching" types
  // were removed, per questionTypes.ts's own comment; an unvalidated API
  // payload) can still carry an unlisted `.type` at runtime. The function
  // then falls off the end of the switch and implicitly returns
  // `undefined`, which crashes several call-frames away (computeAnswerByteCap's
  // `for...of`, isCorrect's `.some`) with a confusing error instead of
  // failing clearly at the actual bad input.
  const legacy = { type: "blank", value: "colour" } as unknown as AnswerKeyEntry;
  const result = canonicalizeAnswerKeyEntry(legacy);
  assert.notEqual(result, undefined, "canonicalizeAnswerKeyEntry silently returned undefined for entry.type='blank'");
});

// --- submit_answers batching -------------------------------------------
//
// These guard the sizing that decides how many answers ride in one
// instruction. Getting it wrong high does not fail a unit test -- it fails
// a candidate's submission mid-exam with an oversized transaction -- so the
// bound is asserted here rather than trusted.

test("a full paper is one instruction at the cap this app actually produces", () => {
  // mcq/trueFalse canonicalize to exactly 1 byte, so every session the
  // create page can build has answer_byte_cap = 1. If this ever stops
  // holding, the flush starts splitting and the claim in its comment is
  // no longer true.
  assert.ok(
    answersPerInstruction(1) >= MAX_QUESTIONS,
    `expected a 120-question paper to fit one instruction, got ${answersPerInstruction(1)}`
  );
  assert.equal(chunkAnswerEntries(Array.from({ length: MAX_QUESTIONS }, (_, i) => i), 1).length, 1);
});

test("the encoded argument never exceeds the budget, for every cap", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: MAX_ANSWER_BYTES }), (cap) => {
      const n = answersPerInstruction(cap);
      // Borsh: 4-byte vec length, then per entry a u8 index, a 4-byte
      // vec length and the answer bytes at their worst case.
      const encoded = 4 + n * (1 + 4 + cap);
      assert.ok(n >= 1, `cap ${cap} produced a non-positive batch size`);
      assert.ok(encoded <= 800, `cap ${cap}: ${n} entries encode to ${encoded} bytes`);
    })
  );
});

test("chunking loses nothing, reorders nothing, and leaves no empty chunk", () => {
  fc.assert(
    fc.property(
      fc.array(fc.integer(), { maxLength: MAX_QUESTIONS }),
      fc.integer({ min: 1, max: MAX_ANSWER_BYTES }),
      (entries, cap) => {
        const chunks = chunkAnswerEntries(entries, cap);
        assert.deepEqual(chunks.flat(), entries);
        for (const chunk of chunks) {
          assert.ok(chunk.length > 0, "an empty chunk would send an empty instruction");
          assert.ok(chunk.length <= answersPerInstruction(cap));
        }
        // No chunks at all only when there was nothing to send.
        assert.equal(chunks.length === 0, entries.length === 0);
      }
    )
  );
});
