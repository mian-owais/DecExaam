import type { VercelRequest, VercelResponse } from "@vercel/node";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../../_db.js";
import { auditLog, testListings } from "../../../src/db/schema.js";
import { requireTeacherWallet } from "../../_auth.js";
import { firstParam, parseSessionId, sameWallet } from "../../_ids.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }

  const wallet = requireTeacherWallet(req);
  if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

  // The session id, lowercased (see api/tests/[pda]/meta.ts's pdaFromReq).
  const pda = parseSessionId(firstParam(req.query.pda));
  if (!pda) return void res.status(400).json({ error: "missing or invalid test id" });

  const database = db();
  const [listing] = await database.select().from(testListings).where(eq(testListings.testPda, pda)).limit(1);
  if (!listing || !sameWallet(listing.createdByWallet, wallet)) {
    res.status(403).json({ error: "you are not the creator of this test" });
    return;
  }

  // Optional ?studentId= narrows this test's audit trail down to one
  // candidate -- used by the candidate drawer's activity timeline. Still
  // scoped to this test_pda (and therefore this teacher's own ownership
  // check above), never a student's activity across other teachers' tests.
  const rawStudentId = req.query.studentId;
  const studentId = Array.isArray(rawStudentId) ? rawStudentId[0] : rawStudentId;

  const whereClause = studentId
    ? and(eq(auditLog.testPda, pda), eq(auditLog.studentId, studentId))
    : eq(auditLog.testPda, pda);

  const rows = await database.select().from(auditLog).where(whereClause).orderBy(desc(auditLog.createdAt)).limit(200);
  res.status(200).json(rows);
}
