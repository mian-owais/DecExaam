import type { VercelRequest, VercelResponse } from "@vercel/node";
import { eq } from "drizzle-orm";
import { db } from "../_db.js";
import { auditLog, joinRequests, notifications, testListings } from "../../src/db/schema.js";
import { requireStudent, requireTeacherWallet } from "../_auth.js";

/**
 * The two ways a pending join request stops being pending without being
 * approved: the student withdraws it, or the creator turns it down.
 *
 * One file rather than the previous `[id]/cancel.ts` + `[id]/reject.ts`
 * because the Hobby plan caps a deployment at 12 Vercel Functions and this
 * project sits exactly on that line -- merging these two is what paid for
 * `api/rpc.ts`. They already shared their whole shape: POST only, load the
 * request, check the caller may act on it, refuse unless still pending,
 * update, write an audit row.
 *
 * The request id moved from the path to the body. `api/requests/[id]/
 * [action].ts` would have kept the old URLs, but that is two consecutive
 * dynamic segments, a routing shape nothing in this deployment exercises
 * -- and a catch-all was tried here once before and failed at *runtime*,
 * not at build. `<static>/[action].ts` is the shape `api/auth/[action].ts`
 * and `api/students/[action].ts` already prove works. Sibling static files
 * (`batch-register.ts`, `prepare-register.ts`) keep their own routes:
 * static segments win over dynamic ones.
 */

type Body = { id?: unknown; reason?: unknown };

function actionFromReq(req: VercelRequest): string | null {
  const raw = req.query.action;
  const action = Array.isArray(raw) ? raw[0] : raw;
  return action || null;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }

  const action = actionFromReq(req);
  if (action !== "cancel" && action !== "reject") {
    res.status(404).json({ error: "unknown action" });
    return;
  }

  const { id, reason } = (req.body ?? {}) as Body;
  if (typeof id !== "string" || !id) return void res.status(400).json({ error: "missing request id" });

  const database = db();

  if (action === "cancel") {
    const studentId = requireStudent(req);
    if (!studentId) return void res.status(401).json({ error: "not signed in" });

    const [request] = await database.select().from(joinRequests).where(eq(joinRequests.id, id)).limit(1);
    // Not-yours and not-found are the same answer on purpose: otherwise
    // this endpoint confirms whether an arbitrary request id exists.
    if (!request || request.studentId !== studentId) return void res.status(404).json({ error: "request not found" });
    if (request.status !== "pending") return void res.status(409).json({ error: "only a pending request can be cancelled" });

    const [listing] = await database.select().from(testListings).where(eq(testListings.testPda, request.testPda)).limit(1);
    if (listing && listing.allowCancellation === "false") {
      return void res.status(403).json({ error: "the test creator has disabled cancellations for this test" });
    }

    await database.update(joinRequests).set({ status: "cancelled", decidedAt: new Date() }).where(eq(joinRequests.id, id));
    await database.insert(auditLog).values({
      actorType: "student", actorId: studentId, action: "cancelled", testPda: request.testPda, studentId,
    });
    res.status(200).json({ ok: true });
    return;
  }

  const wallet = requireTeacherWallet(req);
  if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

  const [request] = await database.select().from(joinRequests).where(eq(joinRequests.id, id)).limit(1);
  if (!request) return void res.status(404).json({ error: "request not found" });

  const [listing] = await database.select().from(testListings).where(eq(testListings.testPda, request.testPda)).limit(1);
  if (!listing || listing.createdByWallet !== wallet) return void res.status(403).json({ error: "you are not the creator of this test" });
  if (request.status !== "pending") return void res.status(409).json({ error: "only a pending request can be rejected" });

  const trimmedReason = typeof reason === "string" ? reason.trim() || null : null;

  await database
    .update(joinRequests)
    .set({ status: "rejected", decidedAt: new Date(), decidedByWallet: wallet, rejectionReason: trimmedReason })
    .where(eq(joinRequests.id, id));

  await database.insert(auditLog).values({
    actorType: "teacher", actorId: wallet, action: "rejected", testPda: request.testPda, studentId: request.studentId,
    details: trimmedReason ? { reason: trimmedReason } : undefined,
  });
  await database.insert(notifications).values({
    studentId: request.studentId,
    message: `Your request to join "${listing.title}" was not approved${trimmedReason ? `: ${trimmedReason}` : "."}`,
  });

  res.status(200).json({ ok: true });
}
