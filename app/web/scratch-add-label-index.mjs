/**
 * Throwaway migration: adds the index behind the new cross-session label
 * search (api/tests/meta.ts's handleRollLabelSearch). Safe to re-run.
 *
 *   DATABASE_URL='<unpooled connection string>' node scratch-add-label-index.mjs
 *
 * Delete this file once it has run.
 */
import { neon } from "@neondatabase/serverless";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL to the UNPOOLED Neon connection string and re-run.");
  process.exit(1);
}
if (url.includes("-pooler.")) {
  console.error("That looks like the POOLED string (it contains '-pooler.'). Use the unpooled one.");
  process.exit(1);
}

const sql = neon(url);

// The query is `WHERE lower(label) = lower($1)`, so the index has to be on
// lower(label) -- a plain index on `label` cannot serve a call on it. The
// existing unique index leads with test_pda and is no use for a
// label-only filter.
process.stdout.write("creating roll_labels_label_lower_idx ... ");
const t0 = Date.now();
await sql.query(`CREATE INDEX IF NOT EXISTS roll_labels_label_lower_idx ON roll_labels (lower(label))`);
console.log(`ok (${Date.now() - t0}ms)`);

console.log("\nIndexes on roll_labels:");
for (const r of await sql.query(
  `SELECT indexname FROM pg_indexes WHERE tablename = 'roll_labels' ORDER BY indexname`
)) {
  console.log(`  ${r.indexname}`);
}

const [{ n }] = await sql.query(`SELECT count(*)::int AS n FROM roll_labels`);
console.log(`\nroll_labels rows: ${n}`);

// Forced, because on a small table the planner will correctly prefer a
// sequential scan and tell us nothing about whether the index is usable.
console.log("\nPlan for the label search (seqscan disabled, to prove the index can serve it):");
const [, plan] = await sql.transaction([
  sql.query("SET LOCAL enable_seqscan = off"),
  sql.query(`EXPLAIN SELECT test_pda, roll_number FROM roll_labels WHERE lower(label) = lower('BC1') LIMIT 50`),
]);
for (const r of plan) console.log("  " + r["QUERY PLAN"]);
