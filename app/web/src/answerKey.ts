import { AnswerKeyEntry, MAX_ANSWER_BYTES, Question, RawAnswer } from "./questionTypes";

/**
 * Normalization is the contract between this app and the on-chain program:
 * the program only ever compares raw bytes for equality, so the *same*
 * rules have to produce the *same* bytes whether they're building the
 * teacher's answer key or normalizing a candidate's submitted answer.
 * Question type never reaches the chain -- only these bytes do.
 */
function normalizeBlankText(text: string): Uint8Array {
  const bytes = new TextEncoder().encode(text.trim().toLowerCase());
  if (bytes.length > MAX_ANSWER_BYTES) {
    throw new Error(`answer exceeds ${MAX_ANSWER_BYTES} bytes once normalized`);
  }
  return bytes;
}

/**
 * Same normalization `normalizeBlankText` applies, without throwing --
 * lets a caller check a candidate blank-answer string *before* committing
 * to it (filtering an AI-generated `accepted` list, validating a teacher's
 * manual entry) instead of only discovering it's too long when
 * `canonicalizeAnswerKeyEntry` throws well after the fact. Note this is a
 * byte, not character, count: accented/non-ASCII characters cost more than
 * one byte each, so a 24-character string can still fail this.
 */
export function fitsBlankAnswerLimit(text: string): boolean {
  return new TextEncoder().encode(text.trim().toLowerCase()).length <= MAX_ANSWER_BYTES;
}

/** Canonicalizes a candidate's raw answer into the bytes `submit_answer` sends on-chain. */
export function canonicalizeAnswer(raw: RawAnswer): Uint8Array {
  switch (raw.type) {
    case "mcq":
      return new Uint8Array([raw.selectedOptionIndex]);
    case "trueFalse":
      return new Uint8Array([raw.value ? 1 : 0]);
    case "blank":
      return normalizeBlankText(raw.text);
    case "matching":
      return new Uint8Array(raw.rightIndices);
  }
}

/** Canonicalizes a teacher's answer-key entry into its accepted variant(s). */
export function canonicalizeAnswerKeyEntry(entry: AnswerKeyEntry): Uint8Array[] {
  switch (entry.type) {
    case "mcq":
      return [new Uint8Array([entry.correctOptionIndex])];
    case "trueFalse":
      return [new Uint8Array([entry.correct ? 1 : 0])];
    case "blank":
      return entry.accepted.filter((s) => s.trim().length > 0).map(normalizeBlankText);
    case "matching":
      return [new Uint8Array(entry.correctRightIndices)];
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
      case "blank":
        return { type: "blank", text: "" };
      case "matching":
        return { type: "matching", rightIndices: question.left.map(() => -1) };
    }
  }
  switch (question.type) {
    case "mcq":
      return { type: "mcq", selectedOptionIndex: bytes[0] };
    case "trueFalse":
      return { type: "trueFalse", value: bytes[0] === 1 };
    case "blank":
      return { type: "blank", text: new TextDecoder().decode(bytes) };
    case "matching":
      return { type: "matching", rightIndices: Array.from(bytes) };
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

/**
 * Byte-for-byte matches Borsh's encoding of the program's
 * `Vec<QuestionAnswerKey>` (where `QuestionAnswerKey { accepted: Vec<Vec<u8>> }`)
 * -- a single-field struct serializes identically to its field alone, so
 * this is exactly `Vec<Vec<Vec<u8>>>`: a u32 length prefix at every level,
 * then raw bytes at the leaves. Hand-rolled rather than pulling in a borsh
 * library, since the shape is small and fixed and this way there's nothing
 * to get out of sync with the Rust side's derive output.
 */
export function serializeAnswerKeyTable(table: Uint8Array[][]): Uint8Array {
  const parts: Uint8Array[] = [u32le(table.length)];
  for (const accepted of table) {
    parts.push(u32le(accepted.length));
    for (const variant of accepted) {
      parts.push(u32le(variant.length), variant);
    }
  }
  return concatBytes(parts);
}

/** sha256(borsh(table) || salt) -- must match `initialize_test_session`'s `answer_key_commitment`. */
export async function answerKeyCommitment(table: Uint8Array[][], salt: Uint8Array): Promise<Uint8Array> {
  const preimage = concatBytes([serializeAnswerKeyTable(table), salt]);
  const digest = await crypto.subtle.digest("SHA-256", preimage as BufferSource);
  return new Uint8Array(digest);
}
