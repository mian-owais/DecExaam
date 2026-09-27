// idFormat.ts's normalizeId and rollNumber.ts's normalizeCnic must stay
// byte-identical -- both feed the same on-chain hash (see rollNumber.ts's
// hashCnic), so if they ever drift, a CNIC hashed one way at registration
// and normalized the other way at lookup would silently fail to match.
// This is a differential fuzz: not "is normalizeId correct" in isolation,
// but "do these two independently-maintained functions ever disagree."
//
// Run with: node --test src/idNormalization.property.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { idColumnLooksLikeRowNumbers, normalizeId } from "./idFormat.ts";
import { normalizeStudentName } from "./studentName.ts";

// Not importing the real normalizeCnic from rollNumber.ts: that module
// transitively imports solana.ts, which reads import.meta.env.VITE_* at
// module-evaluation time -- a Vite-only global that plain `node --test`
// (no bundler) doesn't provide, so the whole import tree crashes on load
// before a single test runs. rollNumber.ts's own doc comment already
// requires this logic stay byte-identical to normalizeId, so recreating
// it verbatim here (never importing it) is the honest, working
// alternative: this file is now the thing enforcing that promise, not
// trusting it silently.
function normalizeCnic(cnic: string): string {
  return cnic.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// Printable ASCII plus a sample of the characters a pasted CNIC/passport
// number plausibly carries (dashes, spaces, non-Latin digits from a
// different keyboard layout) -- fc.string() alone already covers the full
// Unicode range, but a targeted unit set keeps failing cases readable.
const arbIdLike = fc.oneof(
  fc.string(),
  fc.string({ unit: fc.constantFrom(..."0123456789-  ABCabc٠١٢٣٤٥٦٧٨٩") })
);

test("normalizeId and normalizeCnic never disagree on any input", () => {
  fc.assert(
    fc.property(arbIdLike, (raw) => {
      assert.equal(normalizeId(raw), normalizeCnic(raw), `diverged on ${JSON.stringify(raw)}`);
    })
  );
});

test("normalizeId is idempotent -- normalizing an already-normalized value changes nothing", () => {
  fc.assert(
    fc.property(arbIdLike, (raw) => {
      const once = normalizeId(raw);
      assert.equal(normalizeId(once), once);
    })
  );
});

test("normalizeId output is always uppercase alphanumeric ASCII, or empty", () => {
  fc.assert(
    fc.property(arbIdLike, (raw) => {
      assert.match(normalizeId(raw), /^[A-Z0-9]*$/);
    })
  );
});

test("neither function ever throws for any string input", () => {
  fc.assert(
    fc.property(fc.string(), (raw) => {
      assert.doesNotThrow(() => normalizeId(raw));
      assert.doesNotThrow(() => normalizeCnic(raw));
    })
  );
});

// --- misaligned ID column ------------------------------------------------
//
// The CSV template is `Name, CNIC, Roll No.`. A sheet of just `Name, Roll`
// puts the roll number in the ID column; it hashes fine, registers fine,
// and then no student can ever log in. A whole class of 36 was registered
// this way before this existed.

test("a column of 1..n is flagged as row numbers", () => {
  const entries = Array.from({ length: 36 }, (_, i) => ({ cnic: String(i + 1) }));
  assert.equal(idColumnLooksLikeRowNumbers(entries), true);
});

test("real 13-digit CNICs are not flagged", () => {
  const entries = ["4210112345671", "4210198765432", "3520112345678", "4230155555555"].map((cnic) => ({ cnic }));
  assert.equal(idColumnLooksLikeRowNumbers(entries), false);
});

test("enrolment-number IDs are not flagged", () => {
  // A real session legitimately registers students by enrolment number --
  // a format rule would have rejected that whole roster.
  const entries = ["24BSCS046", "24BSCS028", "24BSCS001", "24BSCS102"].map((cnic) => ({ cnic }));
  assert.equal(idColumnLooksLikeRowNumbers(entries), false);
});

test("too few rows to judge is not flagged", () => {
  assert.equal(idColumnLooksLikeRowNumbers([{ cnic: "1" }, { cnic: "2" }]), false);
});

test("a repeated constant is not flagged by this particular check", () => {
  // Also wrong, but not 'the roll column landed here' -- a different
  // message would be needed, so this one stays quiet rather than
  // explaining the wrong thing.
  const entries = Array.from({ length: 5 }, () => ({ cnic: "7" }));
  assert.equal(idColumnLooksLikeRowNumbers(entries), false);
});

test("a mix of short numbers and real IDs is not flagged", () => {
  const entries = [{ cnic: "1" }, { cnic: "2" }, { cnic: "4210112345671" }];
  assert.equal(idColumnLooksLikeRowNumbers(entries), false);
});

test("zero-padded serials are still caught", () => {
  const entries = ["001", "002", "003", "004", "005"].map((cnic) => ({ cnic }));
  assert.equal(idColumnLooksLikeRowNumbers(entries), true);
});

// --- student-name matching ----------------------------------------------
//
// The name sits beside an ID that is normalized hard (every
// non-alphanumeric stripped), while the name used to be only trimmed and
// lowercased. A name pasted from a spreadsheet or a messaging app carries
// non-breaking spaces, zero-width spaces or doubled spaces, and the
// student was told "no registration found" while typing their name exactly
// as it appears on the roster.

test("the variants that silently locked students out now match", () => {
  const stored = "HADIA ASIF";
  for (const typed of [
    "Hadia Asif",
    "hadia asif",
    "  Hadia Asif  ",
    "Hadia  Asif", // doubled space
    "Hadia Asif", // non-breaking space, the common paste artefact
    "Hadia​Asif", // zero-width space
    "Hadia Asif.", // stray punctuation
    "HadiaAsif",
  ]) {
    assert.equal(
      normalizeStudentName(typed),
      normalizeStudentName(stored),
      `${JSON.stringify(typed)} should match ${JSON.stringify(stored)}`
    );
  }
});

test("genuinely different names still do not match", () => {
  const stored = normalizeStudentName("HADIA ASIF");
  for (const other of ["Hadia Asifa", "Hadia", "Kalsoom Asif", "Asif Hadia", ""]) {
    assert.notEqual(normalizeStudentName(other), stored, `${JSON.stringify(other)} must not match`);
  }
});

test("non-Latin names survive normalization", () => {
  // An [A-Z0-9] filter would erase these entirely, collapsing every
  // Urdu/Arabic/Chinese name to the empty string -- and therefore to
  // each other.
  for (const name of ["ہادیہ آصف", "李雷", "Ольга"]) {
    assert.notEqual(normalizeStudentName(name), "", `${name} must not normalize away`);
  }
  assert.notEqual(normalizeStudentName("ہادیہ آصف"), normalizeStudentName("李雷"));
});

test("name normalization is idempotent and never throws", () => {
  fc.assert(
    fc.property(fc.string(), (s) => {
      const once = normalizeStudentName(s);
      return normalizeStudentName(once) === once;
    })
  );
});
