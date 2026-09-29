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

/** Canonicalizes a candidate's raw answer into the bytes `submit_answer` sends on-chain. */
export function canonicalizeAnswer(raw: RawAnswer): Uint8Array {
  switch (raw.type) {
    case "mcq":
      return new Uint8Array([raw.selectedOptionIndex]);
    case "trueFalse":
      return new Uint8Array([raw.value ? 1 : 0]);
  }
}

/** Canonicalizes a teacher's answer-key entry into its accepted variant(s). */
export function canonicalizeAnswerKeyEntry(entry: AnswerKeyEntry): Uint8Array[] {
  switch (entry.type) {
    case "mcq":
      return [new Uint8Array([entry.correctOptionIndex])];
    case "trueFalse":
      return [new Uint8Array([entry.correct ? 1 : 0])];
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

/**
 * How many answers may travel in one `submit_answers` instruction.
 *
 * The instruction takes a batch, so a whole paper is usually one call --
 * but "usually" is not "always", and the one that doesn't fit must be
 * split here rather than discovered as a failed transaction mid-exam. The
 * transaction packer in solana.ts cannot help: it packs whole instructions
 * into transactions and has no way to split an oversized one.
 *
 * Borsh cost of the argument is `4 + n * (1 + 4 + answerByteCap)` — a
 * vector length, then per entry a `u8` index, a vector length and the
 * bytes. `BUDGET` is what a transaction has left for instruction data once
 * the signature, message header, four account keys, blockhash, the
 * discriminator and the ComputeBudget instructions sendBatch prepends have
 * all been paid for; it is deliberately conservative, because being wrong
 * low costs one extra transaction and being wrong high costs a rejected
 * submission.
 *
 * At the cap this app actually produces (1, since mcq/trueFalse are one
 * byte each) this returns more than MAX_QUESTIONS, so a full paper is a
 * single instruction and the chunking never engages.
 */
export function answersPerInstruction(answerByteCap: number): number {
  const BUDGET = 800;
  const perEntry = 1 + 4 + Math.max(1, answerByteCap);
  return Math.max(1, Math.floor((BUDGET - 4) / perEntry));
}

/** Splits `entries` into groups that each fit one `submit_answers` call. */
export function chunkAnswerEntries<T>(entries: T[], answerByteCap: number): T[][] {
  const per = answersPerInstruction(answerByteCap);
  const chunks: T[][] = [];
  for (let i = 0; i < entries.length; i += per) {
    chunks.push(entries.slice(i, i + per));
  }
  return chunks;
}

/**
 * The true longest accepted answer across a session's whole key, clamped to
 * `MAX_ANSWER_BYTES` -- becomes `TestSession.answer_byte_cap` on-chain,
 * replacing a flat `MAX_ANSWER_BYTES` reservation on every question
 * regardless of type. mcq/trueFalse are always exactly 1 byte (see
 * `canonicalizeAnswerKeyEntry` above), so an all-mcq/trueFalse session gets
 * `answer_byte_cap = 1`; one with any `blank`/`matching` question gets
 * whatever that session's longest actual accepted answer needs, never a
 * one-size-fits-all ceiling. Mirrored by `compute_answer_byte_cap` in the
 * Rust test suite (programs/decexam/tests/common/mod.rs) -- keep both in
 * sync if this logic changes.
 */
export function computeAnswerByteCap(entries: AnswerKeyEntry[]): number {
  let max = 1;
  for (const entry of entries) {
    for (const variant of canonicalizeAnswerKeyEntry(entry)) {
      max = Math.max(max, variant.length);
    }
  }
  return Math.min(max, MAX_ANSWER_BYTES);
}

/** sha256(borsh(table) || salt) -- must match `initialize_test_session`'s `answer_key_commitment`. */
export async function answerKeyCommitment(table: Uint8Array[][], salt: Uint8Array): Promise<Uint8Array> {
  const preimage = concatBytes([serializeAnswerKeyTable(table), salt]);
  const digest = await crypto.subtle.digest("SHA-256", preimage as BufferSource);
  return new Uint8Array(digest);
}
