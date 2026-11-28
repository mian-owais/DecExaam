import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { buildCertificateVerifyUrl, parseCertificateLink } from "./certificateLink";

/**
 * Re-declared rather than imported, matching brandLogo.property.test.ts:
 * if the real rules in certificateLink.ts/rollLabels.ts drift, these
 * tests must fail rather than silently drift with them.
 */
const SESSION_ID_RE = /^0x[0-9a-f]{64}$/;
const ROLL_LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{0,19}$/;

const arbSessionId = fc
  .array(fc.constantFrom(..."0123456789abcdefABCDEF"), { minLength: 64, maxLength: 64 })
  .map((cs) => `0x${cs.join("")}`);

const arbLabel = fc
  .array(fc.constantFrom(..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 -"), {
    minLength: 1,
    maxLength: 20,
  })
  .map((cs) => cs.join(""))
  .filter((s) => ROLL_LABEL_RE.test(s));

const arbOrigin = fc.constantFrom(
  "https://decexam-dev.vercel.app",
  "https://decexam.vercel.app",
  "http://localhost:5173",
  "https://exams.some-school.edu.pk"
);

test("round-trips every (sessionId, roll label) a certificate could print", () => {
  fc.assert(
    fc.property(arbOrigin, arbSessionId, arbLabel, (origin, sessionId, roll) => {
      const parsed = parseCertificateLink(buildCertificateVerifyUrl(origin, sessionId, roll));
      assert.deepEqual(parsed, { sessionId: sessionId.toLowerCase(), roll });
    })
  );
});

test("ignores the origin entirely -- the same identifiers parse from any host", () => {
  fc.assert(
    fc.property(arbSessionId, arbLabel, (sessionId, roll) => {
      const a = parseCertificateLink(buildCertificateVerifyUrl("https://decexam-dev.vercel.app", sessionId, roll));
      const b = parseCertificateLink(buildCertificateVerifyUrl("https://totally-unrelated.example", sessionId, roll));
      assert.deepEqual(a, b);
    })
  );
});

test("never returns anything outside its own alphabets, for arbitrary input", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 600 }), (raw) => {
      const parsed = parseCertificateLink(raw);
      if (parsed === null) return;
      assert.ok(SESSION_ID_RE.test(parsed.sessionId), `session id escaped its alphabet: ${JSON.stringify(parsed.sessionId)}`);
      assert.ok(
        /^[1-9][0-9]{0,9}$/.test(parsed.roll) || ROLL_LABEL_RE.test(parsed.roll),
        `roll escaped its alphabet: ${JSON.stringify(parsed.roll)}`
      );
    })
  );
});

test("rejects non-http schemes, including ones that survive URL parsing", () => {
  // javascript: parses fine against a base and keeps its own protocol --
  // the shape check alone would not be enough if the path ever matched.
  for (const raw of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "ftp://x.test/session/abc/certificate?roll=1",
  ]) {
    assert.equal(parseCertificateLink(raw), null, raw);
  }
});

test("rejects wrong shapes", () => {
  const sessionId = `0x${"3f".repeat(32)}`;
  for (const raw of [
    "",
    "not a url at all",
    `https://x.test/session/${sessionId}`, // no /certificate
    `https://x.test/session/${sessionId}/results?roll=1`, // wrong leaf
    `https://x.test/session/${sessionId}/certificate`, // no roll
    `https://x.test/session/${sessionId}/certificate?roll=`, // empty roll
    `https://x.test/Session/${sessionId}/certificate?roll=1`, // case-sensitive
    `https://x.test/a/session/${sessionId}/certificate?roll=1`, // extra segment
    "https://x.test/session/not-a-session-id/certificate?roll=1",
    "https://x.test/session/GuuVyEaGY5apDCXXWZYndFz8GWnx9JRgsr3hofxtVfxo/certificate?roll=1", // a Solana address
    `https://x.test/session/${sessionId.slice(0, -2)}/certificate?roll=1`, // 31 bytes
    `https://x.test/session/${sessionId}00/certificate?roll=1`, // 33 bytes
    `https://x.test/session/${sessionId.slice(2)}/certificate?roll=1`, // no 0x
    `https://x.test/session/0x${"g".repeat(64)}/certificate?roll=1`, // not hex
    `https://x.test/session/${sessionId}/certificate?roll=${"9".repeat(40)}`, // over-long roll
    `https://x.test/session/${sessionId}/certificate?roll=a%00b`, // control character
    `https://x.test/session/${sessionId}/certificate?roll=<b>x</b>`, // markup
  ]) {
    assert.equal(parseCertificateLink(raw), null, raw);
  }
});

test("rejects a path segment smuggled in as %2F", () => {
  const sessionId = `0x${"3f".repeat(32)}`;
  assert.equal(parseCertificateLink(`https://x.test/session/${sessionId}%2Fextra/certificate?roll=1`), null);
});

test("rejects a payload longer than any real certificate link", () => {
  const sessionId = `0x${"3f".repeat(32)}`;
  const padded = `https://x.test/session/${sessionId}/certificate?roll=1&pad=${"x".repeat(600)}`;
  assert.equal(parseCertificateLink(padded), null);
});
