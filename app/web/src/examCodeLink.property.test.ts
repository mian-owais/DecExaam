// Tests for the printed slip's QR link.
//
// The security-relevant property is that the credential lives in the
// FRAGMENT: browsers never transmit a fragment, so it stays out of the
// request line, out of access logs and out of the Referer header. These
// tests pin that, and pin that a scanned value is never treated as
// somewhere to navigate.
//
// Run with: npx tsx --test src/examCodeLink.property.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  buildExamCodeUrl,
  parseExamCodeLink,
  readCodeFromFragment,
} from "./examCodeLink.ts";
import { formatExamCode, generateExamCode } from "./examCode.ts";

const ORIGIN = "https://decexam.example";
const SESSION = `0x${"7a".repeat(32)}`;

test("round-trips session, roll and code", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 9999 }), (roll) => {
      const code = generateExamCode();
      const parsed = parseExamCodeLink(buildExamCodeUrl(ORIGIN, SESSION, String(roll), code));
      assert.deepEqual(parsed, { sessionId: SESSION, roll: String(roll), code });
    })
  );
});

/**
 * The reason the fragment is used at all. If the code ever moved into the
 * query string it would be sent to the server, logged, and leaked via
 * Referer -- so this asserts where it is, not merely that it round-trips.
 */
test("a session id parses in any case and comes back lowercase", () => {
  const code = generateExamCode();
  const upper = `0x${SESSION.slice(2).toUpperCase()}`;
  const parsed = parseExamCodeLink(buildExamCodeUrl(ORIGIN, upper, "4", code));
  assert.equal(parsed?.sessionId, SESSION, "the stores and the contract key on the lowercase form");
});

test("the code is in the fragment and never in the query", () => {
  const code = generateExamCode();
  const url = new URL(buildExamCodeUrl(ORIGIN, SESSION, "12", code));

  assert.equal(url.searchParams.get("roll"), "12", "the roll number is public and may be sent");
  assert.ok(url.hash.includes(code), "the code must be in the fragment");
  assert.ok(!url.search.includes(code), "the code must NOT be in the query string");
  // Everything a server would receive.
  assert.ok(!`${url.pathname}${url.search}`.includes(code));
});

test("display roll labels survive, including ones needing escaping", () => {
  const code = generateExamCode();
  for (const roll of ["9A-07", "24BSCS046", "1", "A/B"]) {
    const parsed = parseExamCodeLink(buildExamCodeUrl(ORIGIN, SESSION, roll, code));
    assert.equal(parsed?.roll, roll, roll);
  }
});

test("a code is accepted in whatever form the fragment carries it", () => {
  const code = generateExamCode();
  // Hyphenated display form, percent-encoded by the builder.
  const parsed = parseExamCodeLink(buildExamCodeUrl(ORIGIN, SESSION, "1", formatExamCode(code)));
  assert.equal(parsed?.code, code, "normalization happens on the way in");
});

test("non-http schemes are refused outright", () => {
  // Parses perfectly well as a URL, which is exactly the hazard.
  assert.equal(parseExamCodeLink("javascript:alert(1)"), null);
  assert.equal(parseExamCodeLink("data:text/html,<script>"), null);
  assert.equal(parseExamCodeLink("file:///etc/passwd"), null);
});

test("the origin is ignored, so a slip printed under any host still works", () => {
  const code = generateExamCode();
  for (const origin of ["https://staging.decexam.example", "http://localhost:5173", "https://exams.school.edu"]) {
    const parsed = parseExamCodeLink(buildExamCodeUrl(origin, SESSION, "3", code));
    assert.equal(parsed?.code, code, origin);
  }
});

test("anything that is not one of our links is null, never a guess", () => {
  for (const bad of [
    "",
    "not a url",
    `${ORIGIN}/session/${SESSION}/certificate?roll=1#c=X`, // wrong page
    `${ORIGIN}/session/${SESSION}/take?roll=1`, // no code
    `${ORIGIN}/session/${SESSION}/take#c=0123456789ABCDEF`, // no roll
    `${ORIGIN}/take?roll=1#c=0123456789ABCDEF`, // no session
    `${ORIGIN}/session//take?roll=1#c=0123456789ABCDEF`, // empty session
    `${ORIGIN}/session/7MQUHeF2cPtR4t2KTvS84K4CHYKghH9fkaRcetU4WVwW/take?roll=1#c=0123456789ABCDEF`, // a Solana address
    `${ORIGIN}/session/${SESSION.slice(0, -2)}/take?roll=1#c=0123456789ABCDEF`, // 31 bytes
    `${ORIGIN}/session/${SESSION}ab/take?roll=1#c=0123456789ABCDEF`, // 33 bytes
    `${ORIGIN}/session/${SESSION.slice(2)}/take?roll=1#c=0123456789ABCDEF`, // no 0x
    `${ORIGIN}/session/${SESSION}/take?roll=1#c=TOOSHORT`, // malformed code
  ]) {
    assert.equal(parseExamCodeLink(bad), null, JSON.stringify(bad));
  }
});

test("parsing never throws, whatever it is handed", () => {
  fc.assert(
    fc.property(fc.string(), (raw) => {
      assert.doesNotThrow(() => parseExamCodeLink(raw));
      assert.doesNotThrow(() => readCodeFromFragment(raw));
    })
  );
});

test("an over-long input is rejected rather than parsed", () => {
  const code = generateExamCode();
  const padded = `${ORIGIN}/session/${SESSION}/take?roll=${"1".repeat(600)}#c=${code}`;
  assert.equal(parseExamCodeLink(padded), null);
});

test("readCodeFromFragment tolerates extra fragment params", () => {
  const code = generateExamCode();
  assert.equal(readCodeFromFragment(`#c=${code}&x=1`), code);
  assert.equal(readCodeFromFragment(`#x=1&c=${code}`), code);
  assert.equal(readCodeFromFragment("#x=1"), null);
  assert.equal(readCodeFromFragment(""), null);
  assert.equal(readCodeFromFragment("#"), null);
  // A lone "%" would make decodeURIComponent throw; URLSearchParams does not.
  assert.doesNotThrow(() => readCodeFromFragment("#c=%"));
});
