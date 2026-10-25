import { createHash } from "node:crypto";
// Tests for the exam code: the per-student credential that closes the
// impersonation and fund-theft findings.
//
// The properties here are security properties, not formatting ones. The
// attacker model is an OFFLINE ORACLE: CandidateSubmissionV2 publishes
// each student's `candidate` pubkey, so a guessed code can be tested
// locally with no network and no rate limit. That is why the code is 80
// bits, and why "a wrong code never derives the right wallet" is the
// assertion that matters most.
//
// Run with: npx tsx --test src/examCode.property.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { Keypair, PublicKey } from "@solana/web3.js";
import {
  EXAM_CODE_LENGTH,
  formatExamCode,
  generateExamCode,
  isValidExamCode,
  normalizeExamCode,
} from "./examCode.ts";
import { deriveStudentKeypair } from "./studentKeypair.ts";

const SESSION = new PublicKey("7MQUHeF2cPtR4t2KTvS84K4CHYKghH9fkaRcetU4WVwW");
const OTHER_SESSION = new PublicKey("DExzNgkZctaxHEcCFL1haLD6QLR46pic38Uq3nwpcGJc");

/* ---------------------------------------------------------------- */
/* format                                                           */
/* ---------------------------------------------------------------- */

test("a generated code is 16 in-alphabet characters", () => {
  for (let i = 0; i < 50; i++) {
    const code = generateExamCode();
    assert.equal(code.length, EXAM_CODE_LENGTH);
    assert.ok(isValidExamCode(code), `${code} should be valid`);
    // Crockford excludes I, L, O and U -- the first three because they are
    // read as 1 and 0, U so a code cannot spell something unfortunate on a
    // sheet handed round a classroom.
    assert.ok(!/[ILOU]/.test(code), `${code} contains an excluded letter`);
  }
});

test("generated codes do not repeat", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 500; i++) seen.add(generateExamCode());
  assert.equal(seen.size, 500, "80 bits should not collide in 500 draws");
});

test("normalizeExamCode is total and idempotent", () => {
  fc.assert(
    fc.property(fc.string(), (raw) => {
      const once = normalizeExamCode(raw);
      assert.equal(normalizeExamCode(once), once, "not idempotent");
      // Alphanumeric and uppercase, with the confusables already folded.
      // NOT necessarily in-alphabet: see the `U` case below.
      assert.ok(/^[0-9A-Z]*$/.test(once), `${JSON.stringify(once)} left a stray character`);
      assert.ok(!/[ILO]/.test(once), `${JSON.stringify(once)} left a confusable unfolded`);
    })
  );
});

/**
 * `U` is excluded from Crockford's alphabet, but unlike I/L/O it is not a
 * confusable -- it is left out so a random code cannot spell something
 * unfortunate. There is therefore nothing correct to fold it to, so
 * normalization leaves it and validation rejects it. Silently mapping it
 * to some other symbol would be worse: it would turn a typo into a
 * different, valid-looking code that derives a wallet owning nothing, and
 * the student would see "no such registration" instead of "check the
 * code".
 */
test("U is left alone by normalization and refused by validation", () => {
  assert.equal(normalizeExamCode("U123456789ABCDEF"), "U123456789ABCDEF");
  assert.ok(!isValidExamCode("U123456789ABCDEF"));
});

/**
 * The transcription cases this exists for: a student reading a printed or
 * photocopied slip. All of these must reach the same key, or they are
 * locked out of their own exam.
 */
test("normalization folds the confusable characters and the display form", () => {
  const code = "0123456789ABCDEF";
  assert.equal(normalizeExamCode(formatExamCode(code)), code, "hyphenated display form");
  assert.equal(normalizeExamCode("0123-4567-89ab-cdef"), code, "lowercase");
  assert.equal(normalizeExamCode("  0123 4567 89AB CDEF  "), code, "spaces");
  // I and L read as 1; O read as 0.
  assert.equal(normalizeExamCode("I123456789ABCDEF"), "1123456789ABCDEF");
  assert.equal(normalizeExamCode("L123456789ABCDEF"), "1123456789ABCDEF");
  assert.equal(normalizeExamCode("O123456789ABCDEF"), "0123456789ABCDEF");
});

test("isValidExamCode rejects the wrong length", () => {
  assert.ok(!isValidExamCode(""));
  assert.ok(!isValidExamCode("0123456789ABCDE"), "15 chars");
  assert.ok(!isValidExamCode("0123456789ABCDEFG"), "17 chars");
  assert.ok(isValidExamCode("0123456789ABCDEF"));
});

test("formatExamCode groups in fours", () => {
  assert.equal(formatExamCode("0123456789ABCDEF"), "0123-4567-89AB-CDEF");
  assert.equal(formatExamCode("0123-4567-89AB-CDEF"), "0123-4567-89AB-CDEF", "already formatted");
});

/* ---------------------------------------------------------------- */
/* derivation -- the security properties                            */
/* ---------------------------------------------------------------- */

test("derivation is deterministic for the same (session, roll, code)", async () => {
  const code = generateExamCode();
  const a = await deriveStudentKeypair(SESSION, 7, code);
  const b = await deriveStudentKeypair(SESSION, 7, code);
  assert.equal(a.publicKey.toBase58(), b.publicKey.toBase58());
});

test("every input is bound into the key", async () => {
  const code = generateExamCode();
  const base = await deriveStudentKeypair(SESSION, 7, code);

  const otherRoll = await deriveStudentKeypair(SESSION, 8, code);
  assert.notEqual(base.publicKey.toBase58(), otherRoll.publicKey.toBase58(), "roll number");

  const otherSession = await deriveStudentKeypair(OTHER_SESSION, 7, code);
  assert.notEqual(base.publicKey.toBase58(), otherSession.publicKey.toBase58(), "session");

  const otherCode = await deriveStudentKeypair(SESSION, 7, generateExamCode());
  assert.notEqual(base.publicKey.toBase58(), otherCode.publicKey.toBase58(), "code");
});

/**
 * The finding, restated as a test. Knowing the session and roll number --
 * both public, and both enumerable from the roster -- must no longer be
 * enough to reach a student's wallet.
 */
test("the public inputs alone no longer derive the student's wallet", async () => {
  const code = generateExamCode();
  const real = await deriveStudentKeypair(SESSION, 7, code);

  // What an attacker can compute from public data: the old
  // sha256(session || u32le(roll)) derivation, written out here because the
  // app no longer contains it.
  const roll = Buffer.alloc(4);
  roll.writeUInt32LE(7, 0);
  const legacy = Keypair.fromSeed(
    new Uint8Array(createHash("sha256").update(Buffer.concat([SESSION.toBuffer(), roll])).digest())
  );
  assert.notEqual(real.publicKey.toBase58(), legacy.publicKey.toBase58());

  // And guessing the code gets them a wallet that owns nothing.
  for (let i = 0; i < 5; i++) {
    const guess = await deriveStudentKeypair(SESSION, 7, generateExamCode());
    assert.notEqual(real.publicKey.toBase58(), guess.publicKey.toBase58());
  }
});

test("a code leaked from one exam does not open another", async () => {
  const code = generateExamCode();
  const here = await deriveStudentKeypair(SESSION, 7, code);
  const there = await deriveStudentKeypair(OTHER_SESSION, 7, code);
  assert.notEqual(here.publicKey.toBase58(), there.publicKey.toBase58());
});

test("the derivation accepts the code as a student would type it", async () => {
  const code = generateExamCode();
  const canonical = await deriveStudentKeypair(SESSION, 7, code);

  for (const variant of [
    formatExamCode(code),
    code.toLowerCase(),
    ` ${formatExamCode(code)} `,
    formatExamCode(code).replace(/-/g, " "),
  ]) {
    const derived = await deriveStudentKeypair(SESSION, 7, variant);
    assert.equal(derived.publicKey.toBase58(), canonical.publicKey.toBase58(), variant);
  }
});
