import type { VercelRequest, VercelResponse } from "@vercel/node";
import { sql } from "drizzle-orm";
import { db } from "../_db.js";
import { rollLabels, testListings } from "../../src/db/schema.js";

/** Bounds the reply, and the work, for a label a hundred tests happen to share. */
const MAX_LABEL_MATCHES = 50;
const MAX_LABEL_LEN = 20;

/**
 * Every `(test_pda, roll_number)` carrying this roll-number label, across
 * all tests.
 *
 * Exists to kill a fan-out. The cross-session login
 * (`findStudentSessions`) has to turn what a candidate typed -- often a
 * creator-chosen label like "BC1" or "24BSCS001" rather than the on-chain
 * integer -- into a roll number, and labels live here, per test. It used
 * to do that by fetching the whole label map of every session the
 * candidate's *name* appeared in: 22 parallel requests for one real
 * student, each 0.5-2.3s, each wrapped in a catch that treated failure as
 * "no labels". Any one of those failing silently dropped a session from
 * the results, so a candidate typing exactly what they were registered
 * with was told no registration existed. One indexed query replaces all
 * of it.
 *
 * Unauthenticated, like the per-test `?resource=rollLabels` GET it
 * complements: a roll-number label is already printed on the class result
 * sheet, so this exposes nothing the sheet doesn't. It returns only
 * `(test_pda, roll_number)` pairs -- no names -- so it can't be used to
 * enumerate who is registered anywhere.
 */
async function handleRollLabelSearch(req: VercelRequest, res: VercelResponse) {
  // Never cached, anywhere. This is small, cheap, and read at the moment a
  // candidate is trying to sit an exam -- a stale copy means their roll
  // number doesn't resolve and they are told they aren't registered.
  // Vercel's default (`public, max-age=0, must-revalidate`) still permits
  // a browser to serve its stored copy when revalidation fails, which on
  // a poor connection is exactly when this is being read.
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }
  const raw = req.query.label;
  const label = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  if (!label || label.length > MAX_LABEL_LEN) {
    res.status(400).json({ error: "missing or oversized label" });
    return;
  }

  const rows = await db()
    .select({ testPda: rollLabels.testPda, rollNumber: rollLabels.rollNumber })
    .from(rollLabels)
    // Case-insensitive to match the client's own comparison
    // (`resolveRollInput` lowercases both sides); a candidate typing
    // "bc1" for a label stored as "BC1" is the same student.
    .where(sql`lower(${rollLabels.label}) = lower(${label})`)
    .limit(MAX_LABEL_MATCHES);

  res.status(200).json(rows);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Routed off `?resource=` rather than its own file: the Hobby plan caps
  // a deployment at 12 Vercel Functions and this project sits exactly on
  // that line. Same reason `api/tests/[pda]/meta.ts` dispatches.
  if (req.query.resource === "rollLabelSearch") {
    await handleRollLabelSearch(req, res);
    return;
  }

  if (req.method !== "GET") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }
  const rows = await db().select().from(testListings);
  res.status(200).json(rows);
}
