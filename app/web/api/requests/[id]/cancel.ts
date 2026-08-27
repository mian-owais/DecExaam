import type { VercelRequest, VercelResponse } from "@vercel/node";
import { eq } from "drizzle-orm";
import { db } from "../../_db.js";
import { auditLog, joinRequests, testListings } from "../../../src/db/schema.js";
import { requireStudent } from "../../_auth.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }

  const studentId = requireStudent(req);
  if (!studentId) return void res.status(401).json({ error: "not signed in" });

  const raw = req.query.id;
  const id = Array.isArray(raw) ? raw[0] : raw;
  if (!id) return void res.status(400).json({ error: "missing request id" });

  const database = db();
  const [request] = await database.select().from(joinRequests).where(eq(joinRequests.id, id)).limit(1);
  if (!request || request.studentId !== studentId) return void res.status(404).json({ error: "request not found" });
  if (request.status !== "pending") return void res.status(409).json({ error: "only a pending request can be cancelled" });

  const [listing] = await database.select().from(testListings).where(eq(testListings.testPda, request.testPda)).limit(1);
  if (listing && listing.allowCancellation === "false") {
    return void res.status(403).json({ error: "the test creator has disabled cancellations for this test" });
  }

  await database.update(joinRequests).set({ status: "cancelled", decidedAt: new Date() }).where(eq(joinRequests.id, id));
  await database.insert(auditLog).values({ actorType: "student", actorId: studentId, action: "cancelled", testPda: request.testPda, studentId });
  res.status(200).json({ ok: true });
}
