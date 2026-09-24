/**
 * Throwaway migration: adds the three missing indexes behind the hot
 * polled queries. Safe to re-run (every statement is IF NOT EXISTS).
 *
 * Run with the UNPOOLED Neon connection string -- drizzle-kit push does
 * not reliably apply changes against this project:
 *
 *   DATABASE_URL='<unpooled connection string>' node scratch-add-indexes.mjs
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

const statements = [
  // NotificationBell polls this for every signed-in student:
  //   WHERE student_id = ? ORDER BY created_at DESC   (api/students/[action].ts:42-44)
  // No DESC in the index: Postgres scans a composite index backwards for
  // a descending ORDER BY on its trailing column.
  `CREATE INDEX IF NOT EXISTS notifications_student_created_idx
     ON notifications (student_id, created_at)`,

  // StudentDashboard's "my requests":
  //   WHERE student_id = ? ORDER BY requested_at DESC (api/students/[action].ts:29-30)
  // The existing unique index leads with test_pda, so it cannot serve this.
  `CREATE INDEX IF NOT EXISTS join_requests_student_requested_idx
     ON join_requests (student_id, requested_at)`,

  // Audit log is append-only and unbounded; audit.ts:38 filters on test_pda.
  `CREATE INDEX IF NOT EXISTS audit_log_test_created_idx
     ON audit_log (test_pda, created_at)`,
];

for (const stmt of statements) {
  const name = stmt.match(/IF NOT EXISTS (\w+)/)[1];
  process.stdout.write(`creating ${name} ... `);
  const t0 = Date.now();
  await sql.query(stmt);
  console.log(`ok (${Date.now() - t0}ms)`);
}

console.log("\nIndexes now on those three tables:");
const rows = await sql.query(
  `SELECT tablename, indexname FROM pg_indexes
    WHERE tablename IN ('notifications','join_requests','audit_log')
    ORDER BY tablename, indexname`
);
for (const r of rows) console.log(`  ${r.tablename}.${r.indexname}`);

console.log("\nRow counts (a planner on a near-empty table may still prefer a seq scan --");
console.log("that is correct behaviour, the index matters once these grow):");
for (const t of ["notifications", "join_requests", "audit_log"]) {
  const [{ n }] = await sql.query(`SELECT count(*)::int AS n FROM ${t}`);
  console.log(`  ${t}: ${n}`);
}

console.log("\nPlan for the notifications poll:");
const plan = await sql.query(
  `EXPLAIN SELECT * FROM notifications
     WHERE student_id = '00000000-0000-0000-0000-000000000000'
     ORDER BY created_at DESC LIMIT 20`
);
for (const r of plan) console.log("  " + r["QUERY PLAN"]);
