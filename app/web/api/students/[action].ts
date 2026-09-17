import type { VercelRequest, VercelResponse } from "@vercel/node";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../_db.js";
import { joinRequests, notifications, studentExamKeys, testListings } from "../../src/db/schema.js";
import { requireStudent } from "../_auth.js";

/**
 * /api/students/requests, /api/students/notifications, and
 * /api/students/exam-key collapsed into one Vercel Function -- see
 * api/auth/[action].ts's doc comment for why (the project is at its
 * Vercel Hobby-plan Serverless Function cap; every new endpoint has to
 * fold into an existing dispatcher rather than add a file).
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

/**
 * Returns the caller's own exam-key envelope for one test -- the
 * encrypted form only (see examKeyVault.ts); this server never has the
 * passphrase or the decrypted key, so there is nothing more sensitive to
 * withhold here than what the student's own browser already sent it.
 */
async function examKeyHandler(req: VercelRequest, res: VercelResponse) {
  const studentId = requireStudent(req);
  if (!studentId) return void res.status(401).json({ error: "not signed in" });
  if (req.method !== "GET") return void res.status(405).json({ error: "method not allowed" });

  const raw = req.query.testPda;
  const testPda = Array.isArray(raw) ? raw[0] : raw;
  if (!testPda) return void res.status(400).json({ error: "missing testPda" });

  const [row] = await db()
    .select({
      pubkey: studentExamKeys.pubkey,
      encryptedSecret: studentExamKeys.encryptedSecret,
      iv: studentExamKeys.iv,
      kdfSalt: studentExamKeys.kdfSalt,
      kdfIterations: studentExamKeys.kdfIterations,
      version: studentExamKeys.version,
    })
    .from(studentExamKeys)
    .where(and(eq(studentExamKeys.studentId, studentId), eq(studentExamKeys.testPda, testPda)))
    .limit(1);

  if (!row) return void res.status(404).json({ error: "no exam key found for this test" });
  res.status(200).json(row);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const raw = req.query.action;
  const action = Array.isArray(raw) ? raw[0] : raw;

  if (action === "requests" && req.method === "GET") return myRequests(req, res);
  if (action === "notifications") return notificationsHandler(req, res);
  if (action === "exam-key") return examKeyHandler(req, res);

  res.status(404).json({ error: "not found" });
}
