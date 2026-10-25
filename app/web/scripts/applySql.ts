/**
 * Applies a .sql file over the Neon HTTP driver, one statement at a time.
 *
 * Exists because this project has no migration history to build on:
 * `drizzle/` has never been tracked, `drizzle-kit generate` therefore
 * emits the entire schema as a fresh `0000_` migration (which fails
 * against a database that already has those tables), and `drizzle-kit
 * push` silently no-ops here. The established workaround has been a
 * throwaway `neon()` script against the unpooled connection string; this
 * is that, kept rather than retyped each time.
 *
 * Statements must therefore be idempotent -- every file under
 * scripts/sql/ uses IF NOT EXISTS -- because there is no ledger recording
 * what has already run.
 *
 *     DATABASE_URL='<unpooled>' npx tsx scripts/applySql.ts scripts/sql/001_used_wallet_challenges.sql
 *
 * Add --dry-run to print the statements without executing them.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { neon } from "@neondatabase/serverless";
import { DATABASE_URL_HINT, loadLocalEnv, requireEnv, withRetry } from "./_env.js";

loadLocalEnv();

const dryRun = process.argv.includes("--dry-run");
const named = process.argv.find((a) => a.endsWith(".sql"));

/**
 * With no file named, every migration under scripts/sql/ is applied in
 * filename order. Safe because each one is `IF NOT EXISTS` throughout --
 * there is no ledger recording what has run (see the note below), so
 * re-running everything is the only way to converge a database of unknown
 * state, and the numeric prefixes are what make "in order" meaningful.
 */
const SQL_DIR = join(import.meta.dirname, "sql");
const files = named
  ? [named]
  : readdirSync(SQL_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((f) => join(SQL_DIR, f));

if (files.length === 0) throw new Error(`no .sql files found in ${SQL_DIR}`);

// Checked only when actually executing -- a dry run is for reading the
// statements and must not require credentials to do it.
const url = dryRun ? process.env.DATABASE_URL : requireEnv("DATABASE_URL", DATABASE_URL_HINT);

/**
 * Strip line comments, then split on ';'. Adequate because these files are
 * hand-written DDL with no string literals, dollar-quoted bodies or
 * semicolons inside identifiers -- do not point this at arbitrary SQL.
 */
function statementsIn(file: string): string[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}

const sql = url ? neon(url) : null;
console.log(`${files.length} file(s)${dryRun ? " (dry run)" : ""}\n`);

let applied = 0;
for (const file of files) {
  const statements = statementsIn(file);
  console.log(`${file.replace(`${SQL_DIR}/`, "")}: ${statements.length} statement(s)`);
  for (const [i, statement] of statements.entries()) {
    const label = statement.replace(/\s+/g, " ").slice(0, 70);
    if (dryRun) {
      console.log(`  [${i + 1}] ${label}`);
      continue;
    }
        // `sql.query(...)`, not `sql(...)`: the Neon driver reserves the
      // bare call for tagged-template use and throws on a plain string.
      await withRetry(`statement ${i + 1}`, () => sql!.query(statement));
    applied++;
    console.log(`  [${i + 1}] ok  ${label}`);
  }
  console.log();
}
console.log(dryRun ? "nothing executed" : `done -- ${applied} statement(s) applied`);
