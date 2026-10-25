-- Per-student exam codes (src/db/schema.ts's `examCodes`).
--
-- The credential that stops a roll number being sufficient to act as a
-- student. Keyed on (test_pda, roll_number) rather than on students.id,
-- because teacher-typed and CSV-imported students have no Postgres
-- account and need codes just as much.
--
-- The UNIQUE index is load-bearing beyond deduplication: it makes code
-- issuance idempotent, so re-running a partly-failed registration batch
-- cannot mint a second code for a seat that already has one. A second
-- code would derive a different wallet and strand whatever the first one
-- was registered against.
--
-- Requires EXAM_CODE_ENCRYPTION_KEY to be set before any code is written.
-- IF NOT EXISTS throughout, so this is safe to re-run. Apply with the
-- UNPOOLED connection string via scripts/applySql.ts.

CREATE TABLE IF NOT EXISTS "exam_codes" (
	"test_pda" text NOT NULL,
	"roll_number" integer NOT NULL,
	"code_encrypted" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "exam_codes_test_roll_idx"
	ON "exam_codes" USING btree ("test_pda","roll_number");
