/** Minimal RFC 4180 CSV helpers -- no library needed for a handful of columns. */

function escapeField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * Builds a CSV string from rows of already-stringified cells, with a
 * leading UTF-8 BOM and CRLF line endings so Excel (and friends) open it
 * correctly -- without the BOM, Excel guesses the wrong encoding for
 * anything outside plain ASCII and renders the file as garbled text
 * instead of a table.
 */
export function buildCsv(rows: string[][]): string {
  const body = rows.map((row) => row.map(escapeField).join(",")).join("\r\n");
  return "﻿" + body;
}

/**
 * Parses a full CSV file's text into rows of fields.
 *
 * ## Why this is one pass over the whole text
 *
 * This used to split the text into physical lines, `.trim()` each one, and
 * only then parse each line independently. That was wrong in two ways that
 * both silently corrupted a roster import rather than failing it:
 *
 *  1. **Quote state cannot survive a split.** RFC 4180 allows a newline
 *     inside a quoted field, and `escapeField` above deliberately quotes
 *     for exactly that reason (its regex includes `\r\n`). Splitting first
 *     meant a cell containing a line break -- which is what every
 *     spreadsheet produces for a multi-line cell -- was torn into two
 *     rows, shifting every column after it. A name or address field with a
 *     pasted line break was enough to do it.
 *  2. **`.trim()` ate real data.** Trimming the whole *line* strips a
 *     leading space from the first cell and a trailing space (or tab) from
 *     the last cell of every row. A student whose name genuinely ends in
 *     whitespace was quietly altered on import. Fields are no longer
 *     trimmed at all: per RFC 4180 spaces are part of the field, and
 *     callers that want them collapsed already normalize (see
 *     `normalizeStudentName`).
 *
 * Blank lines are still dropped, which is deliberate for a roster upload
 * where they are formatting noise rather than data -- but now only a row
 * that is genuinely one unquoted, whitespace-only field. A quoted empty
 * field (`""`) is a real, intentional cell and is kept, and a row of
 * separators (`,,`) is three empty cells, not a blank line.
 */
export function parseCsv(text: string): string[][] {
  const input = text.replace(/^﻿/, "");

  const rows: string[][] = [];
  let fields: string[] = [];
  let field = "";
  let inQuotes = false;
  // Tracked so `""` -- an intentionally empty cell -- is not mistaken for
  // a blank line and dropped.
  let fieldWasQuoted = false;
  let rowHadQuotedField = false;

  const endField = () => {
    fields.push(field);
    if (fieldWasQuoted) rowHadQuotedField = true;
    field = "";
    fieldWasQuoted = false;
  };

  const endRow = () => {
    endField();
    const isBlankLine = fields.length === 1 && !rowHadQuotedField && fields[0].trim() === "";
    if (!isBlankLine) rows.push(fields);
    fields = [];
    rowHadQuotedField = false;
  };

  for (let i = 0; i < input.length; i++) {
    const c = input[i];

    if (inQuotes) {
      if (c === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        // Includes newlines: inside quotes they are content, which is the
        // whole point of the rewrite.
        field += c;
      }
      continue;
    }

    if (c === '"') {
      inQuotes = true;
      fieldWasQuoted = true;
      continue;
    }
    if (c === ",") {
      endField();
      continue;
    }
    if (c === "\r") {
      // CRLF is one terminator, not two.
      if (input[i + 1] === "\n") i++;
      endRow();
      continue;
    }
    if (c === "\n") {
      endRow();
      continue;
    }
    field += c;
  }

  // Close a final row only if one is actually pending. Without this guard
  // a file ending in a newline -- which `buildCsv` does not produce but
  // every real spreadsheet does -- would gain a trailing empty row.
  if (field !== "" || fields.length > 0 || fieldWasQuoted || inQuotes) endRow();

  return rows;
}

/**
 * Parses a single CSV line into its fields.
 *
 * Kept for callers that already hold one line. By its signature it cannot
 * support a field containing a newline -- that needs the whole text, so
 * use `parseCsv` for file input. Unlike the old implementation this does
 * not trim, so boundary whitespace in a cell survives.
 */
export function parseCsvLine(line: string): string[] {
  const rows = parseCsv(line.replace(/[\r\n]+$/, ""));
  // A whitespace-only line parses to no rows (see the blank-line rule);
  // as a *line* parser the honest answer is still one empty field.
  return rows[0] ?? [""];
}
