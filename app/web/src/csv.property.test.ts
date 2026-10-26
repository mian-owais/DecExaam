// Property tests for csv.ts's hand-rolled parser -- the surface an
// uploaded student roster arrives through (RegisterStudents.tsx), so it
// has to handle whatever a real spreadsheet export throws at it without
// crashing, even if the file is malformed.
//
// Two tests here were long left deliberately failing, as wired-in
// regression cases for real bugs: a newline inside a quoted cell tore one
// row into two, and line-level trimming ate boundary whitespace. Both are
// fixed (parseCsv is now a single pass over the whole text) and these
// assert the corrected behaviour.
//
// Run with: npm test (or: npx tsx --test src/csv.property.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { buildCsv, parseCsv, parseCsvLine } from "./csv.ts";

// Characters a real spreadsheet export can plausibly contain in a cell,
// including the ones CSV's own escaping rules care about (quote, comma,
// tab, non-ASCII) and -- since parseCsv became a single pass over the
// whole text -- newlines and boundary spaces too.
//
// Those last two used to be excluded here, because the parser split and
// trimmed lines before parsing and so could not round-trip them. They are
// in now, which is the point: the round-trip property below is the real
// check on the fix, and it exercises embedded newlines and boundary
// whitespace on every run rather than in two hand-written cases.
const arbCell = fc.string({ unit: fc.constantFrom(..."abc123,\"'\té中 \n\r") });
const arbRow = fc.array(arbCell, { minLength: 1, maxLength: 6 });

test("parseCsvLine never throws for any string input", () => {
  fc.assert(fc.property(fc.string(), (line) => assert.doesNotThrow(() => parseCsvLine(line))));
});

test("parseCsv never throws for any string input", () => {
  fc.assert(fc.property(fc.string(), (text) => assert.doesNotThrow(() => parseCsv(text))));
});

test("buildCsv -> parseCsv round-trips every cell exactly, including embedded newlines and boundary whitespace", () => {
  // parseCsv silently drops blank lines (by design, for a roster upload
  // where blank lines are formatting noise, not data) -- restricting to
  // rows with at least one non-empty cell keeps this property meaningful
  // rather than failing on a case the parser explicitly treats as "no row".
  const arbNonBlankRow = arbRow.filter((row) => row.some((c) => c.trim().length > 0));
  fc.assert(
    fc.property(fc.array(arbNonBlankRow, { minLength: 1, maxLength: 20 }), (rows) => {
      const csv = buildCsv(rows);
      const parsed = parseCsv(csv);
      assert.equal(parsed.length, rows.length, `expected ${rows.length} rows back, got ${parsed.length}`);
      for (let i = 0; i < rows.length; i++) {
        assert.deepEqual(parsed[i], rows[i], `row ${i} did not round-trip: ${JSON.stringify(rows[i])}`);
      }
    })
  );
});

test("a line with no special characters and no boundary whitespace splits on commas exactly", () => {
  fc.assert(
    fc.property(fc.array(fc.string({ unit: fc.constantFrom(..."abcXYZ123") }), { minLength: 1, maxLength: 8 }), (cells) => {
      const line = cells.join(",");
      assert.deepEqual(parseCsvLine(line), cells);
    })
  );
});

test("KNOWN EDGE CASE: an unterminated quote does not throw, but stays open for the rest of the line", () => {
  // Not asserting this is "wrong" -- parseCsvLine is deliberately lenient
  // (never throws), and there's no single correct behavior for malformed
  // CSV. This documents the actual behavior as a regression guard, and is
  // expected to keep PASSING: if a future change makes this throw instead,
  // that's a real behavior change worth noticing, not a silent one.
  const result = parseCsvLine('"unterminated,quote,with,commas');
  assert.equal(result.length, 1);
  assert.equal(result[0], "unterminated,quote,with,commas");
});

// --- KNOWN BUGS -----------------------------------------------------
//
// Both found by this file's own round-trip property, not hypothesized in
// advance. Both assert the CORRECT behavior and are EXPECTED TO FAIL right
// now -- unlike the edge case above, these describe two real defects, not
// a deliberate design choice, so the regression guard is written the other
// way around: it should start passing the day someone fixes the
// underlying bug, not the day someone "fixes" the test to match it.

test("a quoted cell containing an embedded newline round-trips", () => {
  // RFC 4180 allows a quoted field to contain embedded newlines, and it
  // is what every spreadsheet produces for a multi-line cell;
  // escapeField quotes for exactly that reason (its regex includes
  // `\r\n`). parseCsv used to split the whole file into lines before
  // parsing any of them, so quote state could not carry across the split
  // and one logical row was torn into two -- shifting every column after
  // it. A roster CSV with a line break pasted into a name or address
  // field was enough to trigger it, and it corrupted the import silently
  // rather than failing it.
  const rows = [["multi\nline", "b"]];
  const csv = buildCsv(rows);
  const parsed = parseCsv(csv);
  assert.deepEqual(parsed, rows, `embedded newline in a quoted cell broke the round-trip: got ${JSON.stringify(parsed)}`);
});

test("parseCsv preserves a cell's leading/trailing whitespace", () => {
  // parseCsv used to `.map((line) => line.trim())` every physical line
  // before parsing it, which trims the *whole line* -- so a leading space
  // on the first cell or a trailing space (or tab) on the last cell of
  // every row was dropped, not just incidental line-ending whitespace. A
  // student name genuinely ending in whitespace was quietly altered on
  // import. Fields are no longer trimmed: per RFC 4180 spaces belong to
  // the field, and callers that want them collapsed normalize themselves
  // (normalizeStudentName).
  const rows = [["a "]];
  const csv = buildCsv(rows);
  const parsed = parseCsv(csv);
  assert.deepEqual(parsed, rows, `boundary whitespace was stripped: got ${JSON.stringify(parsed)}`);
});
