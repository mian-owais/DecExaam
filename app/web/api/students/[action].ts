import type { VercelRequest, VercelResponse } from "@vercel/node";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../_db.js";
import { examCodes, joinRequests, notifications, testListings } from "../../src/db/schema.js";
import { requireStudent } from "../_auth.js";
import { decryptExamCode } from "../_crypto.js";
import { firstParam, parseSessionId } from "../_ids.js";

/**
 * /api/students/requests and /api/students/notifications collapsed into one
 * Vercel Function -- see api/auth/[action].ts's doc comment for why.
 */

async function myRequests(req: VercelRequest, res: VercelResponse) {
  const studentId = requireStudent(req);
  if (!studentId) return void res.status(401).json({ error: "not signed in" });

  const rows = await db()
    .select({
      id: joinRequests.id,
      testPda: joinRequests.testPda,
      status: joinRequests.status,
      requestedAt: joinRequests.requestedAt,
      rollNumber: joinRequests.rollNumber,
      rejectionReason: joinRequests.rejectionReason,
      title: testListings.title,
      allowCancellation: testListings.allowCancellation,
    })
    .from(joinRequests)
    .leftJoin(testListings, eq(joinRequests.testPda, testListings.testPda))
    .where(eq(joinRequests.studentId, studentId))
    .orderBy(desc(joinRequests.requestedAt));

  res.status(200).json(rows);
}

async function notificationsHandler(req: VercelRequest, res: VercelResponse) {
  const studentId = requireStudent(req);
  if (!studentId) return void res.status(401).json({ error: "not signed in" });

  if (req.method === "GET") {
    const rows = await db()
      .select()
      .from(notifications)
      .where(eq(notifications.studentId, studentId))
      .orderBy(desc(notifications.createdAt))
      .limit(50);
    res.status(200).json(rows);
    return;
  }

  if (req.method === "PATCH") {
    const raw = req.query.id;
    const id = Array.isArray(raw) ? raw[0] : raw;
    if (!id) return void res.status(400).json({ error: "missing notification id" });
    await db().update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.id, id), eq(notifications.studentId, studentId)));
    res.status(200).json({ ok: true });
    return;
  }

  res.status(405).json({ error: "method not allowed" });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const raw = req.query.action;
  const action = Array.isArray(raw) ? raw[0] : raw;

  if (action === "requests" && req.method === "GET") return myRequests(req, res);
  if (action === "exam-code" && req.method === "GET") return myExamCode(req, res);
  if (action === "notifications") return notificationsHandler(req, res);

  res.status(404).json({ error: "not found" });
}


/**
 * The signed-in student's own exam code for one test.
 *
 * Authorisation is the whole point of this endpoint, so it is worth being
 * explicit about what establishes it. The session cookie gives a
 * `studentId`; `join_requests` holds the only trustworthy
 * `(testPda, studentId, rollNumber)` link, written by the teacher at
 * approval time; and the code is looked up by the roll number found
 * *there*, never by one supplied in the request. A caller cannot ask for
 * another seat's code, because the roll number is not an input.
 *
 * Only an `approved` request yields a code. A pending or rejected one has
 * no roll number, and a cancelled one should not keep handing out a
 * credential.
 *
 * Note this covers only the self-service population. Teacher-typed and
 * CSV-imported students have no account and no join_requests row, so they
 * receive their code on the printed slip instead -- which is why the
 * slip exists rather than being a convenience.
 */
async function myExamCode(req: VercelRequest, res: VercelResponse) {
  const studentId = requireStudent(req);
  if (!studentId) return void res.status(401).json({ error: "not signed in" });

  // The session id, lowercased to match how `test_pda` is keyed.
  const testPda = parseSessionId(firstParam(req.query.testPda));
  if (!testPda) return void res.status(400).json({ error: "testPda is required" });

  const database = db();
  const [request] = await database
    .select({ rollNumber: joinRequests.rollNumber, status: joinRequests.status })
    .from(joinRequests)
    .where(and(eq(joinRequests.testPda, testPda), eq(joinRequests.studentId, studentId)))
    .limit(1);

  // Not-registered and no-such-test are the same answer, so this cannot
  // be used to probe which tests exist.
  if (!request || request.status !== "approved" || request.rollNumber === null) {
    return void res.status(404).json({ error: "no exam code for this test" });
  }

  const [row] = await database
    .select({ codeEncrypted: examCodes.codeEncrypted })
    .from(examCodes)
    .where(and(eq(examCodes.testPda, testPda), eq(examCodes.rollNumber, request.rollNumber)))
    .limit(1);

  if (!row) {
    // Registered on-chain but no code stored: a pre-exam-code session, or
    // a batch whose code upload failed. Distinguished from "not yours"
    // because the student can act on it -- their teacher can reissue.
    return void res.status(409).json({
      error: "no exam code has been issued for your seat yet -- ask whoever set up the test",
      rollNumber: request.rollNumber,
    });
  }

  res.status(200).json({
    rollNumber: request.rollNumber,
    code: decryptExamCode(row.codeEncrypted),
  });
}
