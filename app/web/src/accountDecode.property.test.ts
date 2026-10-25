// Tests for accountDecode.ts: picking the right account type from its
// discriminator, refusing everything else, and decoding real chain bytes.
//
// What makes this worth testing carefully: a wrong-type decode does NOT
// throw. Borsh reads whatever bytes are there and produces a plausible
// object with nonsense fields, so "it decoded" is not evidence it decoded
// correctly. Every assertion here is about picking the right type, not
// about decoding succeeding.
//
// Run with: npx tsx --test src/accountDecode.property.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  decodeSession,
  decodeSubmission,
  isLegacySession,
  isSession,
  isSubmission,
  sessionMemcmp,
  submissionMemcmp,
  requireSession,
  LEGACY_SESSION_MESSAGE,
  MIN_TEST_SESSION_SIZE,
} from "./accountDecode.ts";

/**
 * Anchor's `sha256("account:<StructName>")[..8]`, pinned as literals.
 *
 * Pinned rather than recomputed from the coder: recomputing would make
 * this test agree with whatever the code currently does, including after
 * an accidental rename. These bytes are also what the on-chain accounts
 * already carry, so changing a struct name is a breaking change to live
 * data and should fail here loudly.
 */
const DISCRIMINATORS = {
  TestSession: "fb43019f2b909fdb", // superseded layout
  TestSessionV2: "2a3ff924df067595",
  CandidateSubmission: "c55c0ae8ff4e2feb", // superseded layout
  CandidateSubmissionV2: "4daaa1be6378ae55",
} as const;

const fromHex = (hex: string) => new Uint8Array(hex.match(/../g)!.map((b) => parseInt(b, 16)));
const toHex = (b: Uint8Array | Buffer | string) =>
  typeof b === "string" ? b : Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** Account bytes with the given discriminator and an arbitrary body. */
function accountOf(name: keyof typeof DISCRIMINATORS, bodyLength: number): Uint8Array {
  const out = new Uint8Array(8 + bodyLength);
  out.set(fromHex(DISCRIMINATORS[name]), 0);
  return out;
}

test("the memcmp filters use the discriminators live accounts already carry", () => {
  // If this fails, a struct was renamed and every existing account on
  // chain has become unreadable -- not a test that needs updating.
  const session = sessionMemcmp();
  const submission = submissionMemcmp();
  assert.equal(session.offset, 0);
  assert.equal(submission.offset, 0);
  assert.notEqual(session.bytes, submission.bytes);
});

test("current accounts are recognised from their own discriminator", () => {
  assert.equal(isSession(accountOf("TestSessionV2", 400)), true);
  assert.equal(isSubmission(accountOf("CandidateSubmissionV2", 100)), true);
});

/**
 * The superseded layout must be refused, not decoded: reading it with the
 * current schema would yield plausible nonsense rather than an error.
 */
test("superseded accounts are never taken for current ones", () => {
  const legacySession = accountOf("TestSession", 400);
  assert.equal(isSession(legacySession), false);
  assert.equal(isLegacySession(legacySession), true);
  assert.equal(decodeSession(legacySession), null);

  const legacySubmission = accountOf("CandidateSubmission", 100);
  assert.equal(isSubmission(legacySubmission), false);
  assert.equal(decodeSubmission(legacySubmission), null);

  assert.equal(isLegacySession(accountOf("TestSessionV2", 400)), false);
});

test("a session is never mistaken for a submission", () => {
  const session = accountOf("TestSessionV2", 400);
  assert.equal(isSession(session), true);
  assert.equal(isSubmission(session), false);
  const submission = accountOf("CandidateSubmissionV2", 100);
  assert.equal(isSubmission(submission), true);
  assert.equal(isSession(submission), false);
});

test("an unrecognized discriminator is null rather than a guess", () => {
  fc.assert(
    fc.property(fc.uint8Array({ minLength: 8, maxLength: 8 }), (prefix) => {
      if ((Object.values(DISCRIMINATORS) as string[]).includes(toHex(prefix))) return;
      const data = new Uint8Array(8 + 400);
      data.set(prefix, 0);
      assert.equal(isSession(data), false);
      assert.equal(isSubmission(data), false);
      assert.equal(isLegacySession(data), false);
      assert.equal(decodeSession(data), null);
      assert.equal(decodeSubmission(data), null);
    })
  );
});

test("truncated and empty data are refused, never decoded", () => {
  assert.equal(isSession(new Uint8Array(0)), false);
  assert.equal(isSession(new Uint8Array(7)), false);
  assert.equal(decodeSession(new Uint8Array(0)), null);
  // Right discriminator, body far too short: this is the garbage-length
  // case the floor exists for, and it must not reach Borsh.
  assert.equal(decodeSession(accountOf("TestSessionV2", 10)), null);
});

test("arbitrary bytes never hang or throw", () => {
  fc.assert(
    fc.property(fc.uint8Array({ minLength: 0, maxLength: 600 }), (data) => {
      decodeSession(data);
      decodeSubmission(data);
    })
  );
});

test("requireSession explains why a session cannot be opened", () => {
  assert.throws(() => requireSession(accountOf("TestSession", 400)), new RegExp(LEGACY_SESSION_MESSAGE.slice(0, 30)));
  assert.throws(() => requireSession(new Uint8Array(20)), /could not read/);
});

/**
 * The floor was once a hardcoded 403 attributed to a four-argument call to
 * a five-argument `space_for`; it silently dropped small sessions from the
 * student-facing list. Erring high has no loud failure mode, which is why
 * it is derived and pinned here and in programs/decexam/tests/min_sizes.rs.
 */
test("the size floor matches the program's true minimum", () => {
  assert.equal(MIN_TEST_SESSION_SIZE, 356);
});

/* ------------------------------------------------------------------ */
/* Real on-chain bytes                                                */
/* ------------------------------------------------------------------ */

/**
 * Captured from devnet: a current session (created during the
 * reveal-threshold verification) and a superseded one.
 *
 * Synthetic bytes cannot cover what these do. A `BorshCoder` built from
 * the raw JSON IDL decodes to **snake_case** field names, because that is
 * how Anchor's JSON output spells them -- while every type in hooks.ts and
 * every consuming component expects camelCase. The failure mode is why
 * these fixtures exist: decoding still succeeds, it just returns an object
 * whose every expected field is `undefined`. Nothing throws, and `tsc`
 * cannot see it because the decode sites cast through `as unknown as`.
 */
const SESSION_BASE64 =
  "Kj/5JN8GdZUCKB+tbgIO+959WO6nrfVNBese1xqN8QmTV+X1BC8iWdQoH61uAg773n1Y7qet9U0F6x7XGo3xCZNX5fUELyJZ1BgAAAByZXZlYWwgZ2F0ZSB2ZXJpZmljYXRpb24CAAAAKB+tbgIO+959WO6nrfVNBese1xqN8QmTV+X1BC8iWdR1AXFXoXc6lk1XxhPaSoQXJPTUSM8M15Ad3axW0a1BqgEBAgOmottqAAAAAAECPAAAAAAAAAABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ4AAABzdG9yZTovL3ZlcmlmefhJ1nMl+s8EF3vGY7LcVEBRgxxYnvWB1BLy66RINOd8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAiixH1cS3M+HXFKAkIHiNjy8FY9FgOsBJixuFsR4JydICAAAAAAEBBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcDgFEBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/w==";

const LEGACY_SESSION_BASE64 =
  "+0MBnyuQn9soH61uAg773n1Y7qet9U0F6x7XGo3xCZNX5fUELyJZ1BIAAABzbW9rZSB0ZXN0IHNlc3Npb24BAAAAKB+tbgIO+959WO6nrfVNBese1xqN8QmTV+X1BC8iWdQBAQAAACgfrW4CDvvefVjup631TQXrHtcajfEJk1fl9QQvIlnUdi2LagAAAAABAQUAAAAAAAAARzZMifFmVmMITm3QfsnBhTlhYatAg30S5KupbHbOS/sRAAAAc3RvcmU6Ly9zbW9rZXRlc3QO/FMk1A5xtAmzpkEUpHrhXI/sfe4LQfXDgrdGMpD5ogAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJQ4UdzYKTrIwhBqkay/6mNnno33+mT+beK6KVp5Ii78AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAf4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const sessionBytes = Buffer.from(SESSION_BASE64, "base64");
const legacyBytes = Buffer.from(LEGACY_SESSION_BASE64, "base64");

test("a real current session is recognised, and a real superseded one is refused", () => {
  assert.equal(isSession(sessionBytes), true);
  assert.notEqual(decodeSession(sessionBytes), null);

  assert.equal(isLegacySession(legacyBytes), true);
  assert.equal(decodeSession(legacyBytes), null);
});

/**
 * The camelCase regression. Asserting the *values* rather than only the
 * key names, so a coder that returned the right shape with empty contents
 * would still fail.
 */
test("decoded fields are camelCase, as hooks.ts and every component expect", () => {
  const s = decodeSession(sessionBytes)!;
  assert.equal(s.keyRevealed, true, "snake_case would make this undefined");
  assert.equal(s.revealThreshold, 2);
  assert.equal(s.revealApprovalBitmap, 3, "both signers approved the reveal");
  assert.equal(s.questionCount, 2);
  assert.equal(s.name, "reveal gate verification");
  assert.ok(Array.isArray(s.signers) && (s.signers as unknown[]).length === 2);

  // None of the snake_case spellings may survive.
  for (const stale of ["key_revealed", "reveal_threshold", "question_count", "layout_version"]) {
    assert.equal(s[stale], undefined, `${stale} should not be present`);
  }
});
