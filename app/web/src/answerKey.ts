import { AnswerKeyEntry, MAX_ANSWER_BYTES, Question, RawAnswer } from "./questionTypes";

/**
 * Normalization is the contract between this app and the on-chain program:
 * the program only ever compares raw bytes for equality, so the *same*
 * rules have to produce the *same* bytes whether they're building the
 * teacher's answer key or normalizing a candidate's submitted answer.
 * Question type never reaches the chain -- only these bytes do. Only mcq
 * and trueFalse exist as question types -- both always exactly 1 byte, by
 * construction, so there's no variable-length encoding left to normalize.
 */

/**
 * Canonicalizes a candidate's raw answer into the bytes `submit_answers`
 * sends on-chain.
 *
 * `selectedOptionIndex` is deliberately NOT range-checked here, unlike in
 * `canonicalizeAnswerKeyEntry` below. `-1` is this app's own "nothing
 * selected" value (see `decodeAnswer`), so it is a normal state for a
 * student's in-progress paper rather than an error, and it canonicalizes
 * to the same `0xFF` the program reads as unanswered. Throwing would turn
 * an untouched question into a crash.
 *
 * The unreachable default does throw: an unknown `type` means the question
 * types and this function have drifted apart, and silently returning
 * `undefined` from a function the chain's bytes come from is the worst
 * available outcome. `TakeTest.tsx`'s `canonicalizeAnswerSafe` already
 * wraps this for the display path.
 */
export function canonicalizeAnswer(raw: RawAnswer): Uint8Array {
  switch (raw.type) {
    case "mcq":
      return new Uint8Array([raw.selectedOptionIndex]);
    case "trueFalse":
      return new Uint8Array([raw.value ? 1 : 0]);
    default: {
      const exhaustive: never = raw;
      throw new Error(`unknown answer type: ${JSON.stringify(exhaustive)}`);
    }
  }
}

/**
 * Canonicalizes a teacher's answer-key entry into its accepted variant(s).
 *
 * Validates the index rather than truncating it. `new Uint8Array([n])`
 * applies JS's ToUint8 semantics, which never throw and silently wrap
 * modulo 256, and `correctOptionIndex` has no declared range -- so before
 * this check two distinguishable indices 256 apart (1 and 257) collided
 * into the same committed byte, and `-1` produced `0xFF`.
 *
 * Both mattered. The collision silently marks the wrong option correct.
 * The `0xFF` case is worse: it is the program's reserved "unanswered"
 * sentinel, `reveal_answer_key_v2` refuses it outright, and `-1` is
 * reachable from the UI's own "nothing selected" state -- so an
 * unselected MCQ made the exam **permanently unscorable at reveal, after
 * everyone had sat it**. Creation is the only point where that is still
 * fixable, and every caller of this runs at creation
 * (`computeAnswerByteCap` from CreateSession.tsx, `answerKeyBytes` for
 * v2), so this is the right place to refuse.
 *
 * Throwing rather than clamping is deliberate: a clamp produces a
 * plausible-looking key that scores the wrong answer.
 */
export function canonicalizeAnswerKeyEntry(entry: AnswerKeyEntry): Uint8Array[] {
  switch (entry.type) {
    case "mcq": {
      const idx = entry.correctOptionIndex;
      if (!Number.isInteger(idx)) {
        throw new Error(`correctOptionIndex must be an integer, got ${idx}`);
      }
      if (idx < 0) {
        throw new Error(`no correct option is selected (correctOptionIndex ${idx})`);
      }
      if (idx > 0xfe) {
        throw new Error(
          `correctOptionIndex ${idx} cannot be stored in one byte (0xFF is reserved for "unanswered")`
        );
      }
      return [new Uint8Array([idx])];
    }
    case "trueFalse":
      return [new Uint8Array([entry.correct ? 1 : 0])];
    default: {
      const exhaustive: never = entry;
      throw new Error(`unknown answer key entry type: ${JSON.stringify(exhaustive)}`);
    }
  }
}

export function isCorrect(question: Question, entry: AnswerKeyEntry, raw: RawAnswer): boolean {
  const answer = canonicalizeAnswer(raw);
  return canonicalizeAnswerKeyEntry(entry).some((accepted) => bytesEqual(accepted, answer));
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return a.every((byte, i) => byte === b[i]);
}

/** Inverse of `canonicalizeAnswer` -- decodes previously-submitted bytes back
 * into an editable draft, so a student reloading the page sees their
 * existing answers instead of a blank form. Empty bytes = unanswered. */
export function decodeAnswer(question: Question, bytes: Uint8Array): RawAnswer {
  if (bytes.length === 0) {
    switch (question.type) {
      case "mcq":
        return { type: "mcq", selectedOptionIndex: -1 };
      case "trueFalse":
        return { type: "trueFalse", value: true };
    }
  }
  switch (question.type) {
    case "mcq":
      return { type: "mcq", selectedOptionIndex: bytes[0] };
    case "trueFalse":
      return { type: "trueFalse", value: bytes[0] === 1 };
  }
}

function u32le(n: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, n, true);
  return buf;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* v2                                                                  */
/* ------------------------------------------------------------------ */

/**
 * Domain tag mixed into the v2 commitment. Must match
 * `ANSWER_KEY_V2_DOMAIN` in reveal_answer_key_v2.rs exactly.
 *
 * v1 hashed `borsh(Vec<QuestionAnswerKey>) || salt`, so the storage format
 * *was* the commitment format. Flattening the key to `Vec<u8>` changes
 * those bytes, and a v1 client committing against a v2 session (or the
 * reverse) would produce a commitment that can never be matched -- leaving
 * the exam permanently unscorable, with the mismatch surfacing only at
 * reveal, after everyone has sat the paper. The tag makes the two formats
 * impossible to confuse rather than merely different.
 */
export const ANSWER_KEY_V2_DOMAIN = new TextEncoder().encode("DECEXAM_KEY_V2");

/**
 * The reserved "no answer recorded" byte. Mirrors `UNANSWERED` in state.rs.
 *
 * A key byte of 0xFF would score every blank as correct, so
 * `reveal_answer_key_v2` refuses it outright (`ReservedAnswerByte`).
 */
export const UNANSWERED_BYTE = 0xff;

/**
 * Flattens a teacher's answer key to the one-byte-per-question form v2
 * stores, refusing anything that cannot be represented.
 *
 * ## Why this validates instead of just converting
 *
 * `canonicalizeAnswerKeyEntry` builds its byte with
 * `new Uint8Array([entry.correctOptionIndex])`, which **truncates mod
 * 256**. Two consequences, both live today and both caught by a currently
 * failing test in `answerKey.property.test.ts`:
 *
 *   - `-1` becomes `255`, and `-1` is this app's own "nothing selected"
 *     sentinel (see `decodeAnswer`). So an answer key built from an
 *     unselected MCQ silently produces the reserved `UNANSWERED` byte.
 *   - Indices 256 apart collide: `1` and `257` both become `1`.
 *
 * Under v1 the first case was a scoring bug (a blank submission could
 * match a blank key). Under v2 it is worse and louder: the reveal is
 * refused on-chain, so the exam becomes **permanently unscorable after
 * everyone has already sat it**. The only place that is still fixable is
 * at creation, which is why this throws rather than clamps -- a clamp
 * would produce a plausible-looking key that scores the wrong answer.
 *
 * `optionCounts` is optional but worth passing: it is what turns "is this
 * a byte" into "is this a real option on that question".
 */
export function answerKeyBytes(entries: AnswerKeyEntry[], optionCounts?: number[]): Uint8Array {
  const out = new Uint8Array(entries.length);

  entries.forEach((entry, i) => {
    // Every message is prefixed with the question number. The underlying
    // validation lives in `canonicalizeAnswerKeyEntry`, which has no idea
    // which question it is looking at -- and "no correct option is
    // selected" is not actionable on a 120-question paper without it.
    const fail = (message: string): never => {
      throw new Error(`question ${i + 1}: ${message}`);
    };

    let variants: Uint8Array[];
    try {
      variants = canonicalizeAnswerKeyEntry(entry);
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }

    if (variants.length !== 1 || variants[0].length !== 1) {
      return fail(
        `v2 stores exactly one byte per question, got ${variants.length} ` +
          `variant(s) of ${variants[0]?.length ?? 0} byte(s)`
      );
    }

    // The one check `canonicalizeAnswerKeyEntry` cannot make: it validates
    // that an index is *storable*, not that it names a real option on this
    // particular question.
    if (entry.type === "mcq") {
      const limit = optionCounts?.[i];
      if (limit !== undefined && entry.correctOptionIndex >= limit) {
        return fail(`correct option ${entry.correctOptionIndex} is outside its ${limit} option(s)`);
      }
    }

    // Belt and braces -- the source now refuses 0xFF, so reaching this
    // would mean the two have drifted apart.
    if (variants[0][0] === UNANSWERED_BYTE) {
      return fail('0xFF is reserved to mean "unanswered" and cannot be an answer key byte');
    }

    out[i] = variants[0][0];
  });

  return out;
}

/**
 * sha256(DOMAIN || u32le(question_count) || key || salt).
 *
 * Must match `reveal_answer_key_v2`'s preimage byte for byte. The length
 * is committed too, so a key cannot be reinterpreted as a shorter one
 * padded with salt bytes.
 */
export async function answerKeyCommitmentV2(key: Uint8Array, salt: Uint8Array): Promise<Uint8Array> {
  const preimage = concatBytes([ANSWER_KEY_V2_DOMAIN, u32le(key.length), key, salt]);
  const digest = await crypto.subtle.digest("SHA-256", preimage as BufferSource);
  return new Uint8Array(digest);
}
