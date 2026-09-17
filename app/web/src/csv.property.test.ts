// Property tests for csv.ts's hand-rolled parser -- the surface an
// uploaded student roster arrives through (RegisterStudents.tsx), so it
// has to handle whatever a real spreadsheet export throws at it without
// crashing, even if the file is malformed.
//
// Run with: npm test (or: npx tsx --test src/csv.property.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { buildCsv, parseCsv, parseCsvLine } from "./csv.ts";

// Characters a real spreadsheet export can plausibly contain in a cell,
// including the ones CSV's own escaping rules care about (quote, comma,
// tab, non-ASCII). CR/LF and leading/trailing space are deliberately
// excluded from the "should round-trip" arbitrary below -- see the two
// KNOWN BUG tests, which cover exactly those two omissions on their own.
const arbCell = fc.string({ unit: fc.constantFrom(..."abc123,\"'\té中") });
const arbRow = fc.array(arbCell, { minLength: 1, maxLength: 6 });

test("parseCsvLine never throws for any string input", () => {
  fc.assert(fc.property(fc.string(), (line) => assert.doesNotThrow(() => parseCsvLine(line))));
});

test("parseCsv never throws for any string input", () => {
  fc.assert(fc.property(fc.string(), (text) => assert.doesNotThrow(() => parseCsv(text))));
});

test("buildCsv -> parseCsv round-trips every cell exactly, for equal-width rows with no embedded newlines or boundary whitespace", () => {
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

test("KNOWN BUG: a quoted cell containing an embedded newline does not round-trip", () => {
  // RFC 4180 explicitly allows a quoted field to contain embedded
  // newlines (a real, common shape: Excel/Sheets produce it for any
  // multi-line cell), and escapeField/buildCsv happily quote a cell for
  // exactly that reason (its regex is `/[",\r\n]/`). But parseCsv splits
  // the *whole file* into lines with `.split(/\r\n|\n|\r/)` BEFORE
  // parseCsvLine ever sees any of it -- quote state from one physical
  // line can't carry over the split, so a single logical row with a
  // newline inside a quoted cell is silently torn into two rows instead
  // of one. Concretely: a roster CSV re-exported from a spreadsheet,
  // where some student's name or address field has a line break pasted
  // into it, would misparse into an extra row and shift every column
  // after it.
  const rows = [["multi\nline", "b"]];
  const csv = buildCsv(rows);
  const parsed = parseCsv(csv);
  assert.deepEqual(parsed, rows, `embedded newline in a quoted cell broke the round-trip: got ${JSON.stringify(parsed)}`);
});

test("KNOWN BUG: parseCsv silently strips a cell's leading/trailing whitespace, even outside quotes", () => {
  // parseCsv does `.map((line) => line.trim())` on every physical line
  // BEFORE handing it to parseCsvLine -- this trims the *whole line*,
  // which means a leading space on the first cell or a trailing space on
  // the last cell of every row is silently dropped, not just incidental
  // line-ending whitespace. A student name genuinely ending in a space
  // (or with meaningful leading whitespace) uploaded via roster CSV would
  // be quietly altered on import.
  const rows = [["a "]];
  const csv = buildCsv(rows);
  const parsed = parseCsv(csv);
  assert.deepEqual(parsed, rows, `boundary whitespace was stripped: got ${JSON.stringify(parsed)}`);
});
