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
  return "\uFEFF" + body;
}

/** Parses a single CSV line into its fields (handles quoted fields, embedded commas, and escaped "" quotes). */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQuotes) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      fields.push(field);
      field = "";
    } else {
      field += c;
    }
  }
  fields.push(field);
  return fields;
}

/** Parses a full CSV file's text into rows of fields, stripping a leading BOM (if present) and blank lines. */
export function parseCsv(text: string): string[][] {
  return text
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map(parseCsvLine);
}
