import type { VercelRequest, VercelResponse } from "@vercel/node";
import { eq } from "drizzle-orm";
import { db } from "../../_db.js";
import { auditLog, joinRequests, notifications, testListings } from "../../../src/db/schema.js";
import { requireTeacherWallet } from "../../_auth.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }

  const wallet = requireTeacherWallet(req);
  if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

  const raw = req.query.id;
  const id = Array.isArray(raw) ? raw[0] : raw;
  if (!id) return void res.status(400).json({ error: "missing request id" });

  const { reason } = (req.body ?? {}) as { reason?: string };
  const database = db();
  const [request] = await database.select().from(joinRequests).where(eq(joinRequests.id, id)).limit(1);
  if (!request) return void res.status(404).json({ error: "request not found" });

  const [listing] = await database.select().from(testListings).where(eq(testListings.testPda, request.testPda)).limit(1);
  if (!listing || listing.createdByWallet !== wallet) return void res.status(403).json({ error: "you are not the creator of this test" });
  if (request.status !== "pending") return void res.status(409).json({ error: "only a pending request can be rejected" });

  await database
    .update(joinRequests)
    .set({ status: "rejected", decidedAt: new Date(), decidedByWallet: wallet, rejectionReason: reason?.trim() || null })
    .where(eq(joinRequests.id, id));

  await database.insert(auditLog).values({
    actorType: "teacher", actorId: wallet, action: "rejected", testPda: request.testPda, studentId: request.studentId,
    details: reason ? { reason } : undefined,
  });
  await database.insert(notifications).values({
    studentId: request.studentId,
    message: `Your request to join "${listing.title}" was not approved${reason ? `: ${reason}` : "."}`,
  });

  res.status(200).json({ ok: true });
}
