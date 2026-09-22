import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { buildCertificateVerifyUrl, parseCertificateLink } from "./certificateLink";

/**
 * Re-declared rather than imported, matching brandLogo.property.test.ts:
 * if the real rules in certificateLink.ts/rollLabels.ts drift, these
 * tests must fail rather than silently drift with them.
 */
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ROLL_LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{0,19}$/;

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

const arbPda = fc
  .array(fc.constantFrom(...BASE58_ALPHABET), { minLength: 32, maxLength: 44 })
  .map((cs) => cs.join(""));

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

test("round-trips every (pda, roll label) a certificate could print", () => {
  fc.assert(
    fc.property(arbOrigin, arbPda, arbLabel, (origin, pda, roll) => {
      const parsed = parseCertificateLink(buildCertificateVerifyUrl(origin, pda, roll));
      assert.deepEqual(parsed, { sessionPda: pda, roll });
    })
  );
});

test("ignores the origin entirely -- the same identifiers parse from any host", () => {
  fc.assert(
    fc.property(arbPda, arbLabel, (pda, roll) => {
      const a = parseCertificateLink(buildCertificateVerifyUrl("https://decexam-dev.vercel.app", pda, roll));
      const b = parseCertificateLink(buildCertificateVerifyUrl("https://totally-unrelated.example", pda, roll));
      assert.deepEqual(a, b);
    })
  );
});

test("never returns anything outside its own alphabets, for arbitrary input", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 600 }), (raw) => {
      const parsed = parseCertificateLink(raw);
      if (parsed === null) return;
      assert.ok(BASE58_RE.test(parsed.sessionPda), `pda escaped its alphabet: ${JSON.stringify(parsed.sessionPda)}`);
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
  const pda = "GuuVyEaGY5apDCXXWZYndFz8GWnx9JRgsr3hofxtVfxo";
  for (const raw of [
    "",
    "not a url at all",
    `https://x.test/session/${pda}`, // no /certificate
    `https://x.test/session/${pda}/results?roll=1`, // wrong leaf
    `https://x.test/session/${pda}/certificate`, // no roll
    `https://x.test/session/${pda}/certificate?roll=`, // empty roll
    `https://x.test/Session/${pda}/certificate?roll=1`, // case-sensitive
    `https://x.test/a/session/${pda}/certificate?roll=1`, // extra segment
    "https://x.test/session/not-base58-0OIl/certificate?roll=1",
    `https://x.test/session/${pda}/certificate?roll=${"9".repeat(40)}`, // over-long roll
    `https://x.test/session/${pda}/certificate?roll=a%00b`, // control character
    `https://x.test/session/${pda}/certificate?roll=<b>x</b>`, // markup
  ]) {
    assert.equal(parseCertificateLink(raw), null, raw);
  }
});

test("rejects a path segment smuggled in as %2F", () => {
  const pda = "GuuVyEaGY5apDCXXWZYndFz8GWnx9JRgsr3hofxtVfxo";
  assert.equal(parseCertificateLink(`https://x.test/session/${pda}%2Fextra/certificate?roll=1`), null);
});

test("rejects a payload longer than any real certificate link", () => {
  const pda = "GuuVyEaGY5apDCXXWZYndFz8GWnx9JRgsr3hofxtVfxo";
  const padded = `https://x.test/session/${pda}/certificate?roll=1&pad=${"x".repeat(600)}`;
  assert.equal(parseCertificateLink(padded), null);
});
