import type { VercelRequest, VercelResponse } from "@vercel/node";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../_db.js";
import { auditLog, examCodes, joinRequests, notifications, testListings } from "../../src/db/schema.js";
import { requireStudent, requireTeacherWallet } from "../_auth.js";
import { decryptExamCode, encryptExamCode } from "../_crypto.js";
import { isValidExamCode, normalizeExamCode } from "../../src/examCode.js";
import { firstParam, parseSessionId, sameWallet } from "../_ids.js";

/**
 * Matches prepare-register.ts's MAX_BATCH. Kept in sync by hand for the
 * same reason that file documents: these are separate Functions with no
 * shared config module.
 */
const MAX_EXAM_CODES_PER_CALL = 100;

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
  const action = actionFromReq(req);

  // Folded in here rather than given its own file: the Hobby plan caps
  // this project at 12 Functions and all 12 are in use, so a new route
  // under api/ would not deploy. Same reason api/auth/[action].ts owns
  // role management. This one needs GET as well as POST, so the
  // method gate moved inside the dispatch.
  if (action === "exam-codes") return examCodesHandler(req, res);

  if (req.method !== "POST") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }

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
  if (!listing || !sameWallet(listing.createdByWallet, wallet)) return void res.status(403).json({ error: "you are not the creator of this test" });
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


/**
 * Issue and re-read the per-student exam codes for one test.
 *
 * `POST { testPda, codes: [{ rollNumber, code }] }` stores them;
 * `GET ?testPda=` returns them decrypted for printing or reprinting.
 *
 * Both are gated on the teacher wallet session **and** ownership of the
 * listing, the same pair `prepare-register.ts` uses -- a wallet session
 * alone would let any signed-in creator read any test's codes, and a code
 * is enough to sit the exam as that student.
 *
 * Codes are written by the teacher's browser rather than minted here. The
 * derived candidate address is an input to `registerStudents`, so the
 * client must know the code before it can build the registration
 * transaction; generating it server-side would mean a round trip in the
 * middle of batch construction with nothing gained. The server's job is
 * durable storage and access control.
 */
async function examCodesHandler(req: VercelRequest, res: VercelResponse) {
  const wallet = requireTeacherWallet(req);
  if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

  const rawTestPda =
    req.method === "GET"
      ? firstParam(req.query.testPda)
      : ((req.body ?? {}) as { testPda?: unknown }).testPda;
  // DELETE carries its target in the body like POST; both are validated
  // below before anything is touched.
  if (!rawTestPda) return void res.status(400).json({ error: "testPda is required" });
  // The session id, lowercased to match how `test_pda` is keyed.
  const testPda = parseSessionId(rawTestPda);
  if (!testPda) return void res.status(400).json({ error: "testPda must be a session id (0x + 64 hex characters)" });

  const database = db();
  const [listing] = await database
    .select()
    .from(testListings)
    .where(eq(testListings.testPda, testPda))
    .limit(1);
  if (!listing || !sameWallet(listing.createdByWallet, wallet)) {
    return void res.status(403).json({ error: "you are not the creator of this test" });
  }

  if (req.method === "GET") {
    const rows = await database
      .select()
      .from(examCodes)
      .where(eq(examCodes.testPda, testPda))
      .orderBy(asc(examCodes.rollNumber));
    return void res.status(200).json({
      items: rows.map((r) => ({ rollNumber: r.rollNumber, code: decryptExamCode(r.codeEncrypted) })),
    });
  }

  if (req.method === "DELETE") {
    // Removing a student must remove their code, or the seat keeps a live
    // credential for a person who is no longer on the roster.
    //
    // It matters because roll numbers are reused: the batch assigns from
    // the current roster maximum, so emptying a roster sends the next
    // student back to roll 1. The code is stored per seat and the POST
    // above deliberately never overwrites it (replacing a seat's code
    // would strand its existing registration), so without this the new
    // occupant of roll 1 is handed the OLD code -- and the person who held
    // that slip before can derive the new student's wallet.
    const { rollNumbers } = (req.body ?? {}) as { rollNumbers?: unknown };
    if (!Array.isArray(rollNumbers) || rollNumbers.length === 0 || rollNumbers.length > MAX_EXAM_CODES_PER_CALL) {
      return void res.status(400).json({ error: "rollNumbers must be a non-empty array" });
    }
    if (!rollNumbers.every((n) => Number.isInteger(n) && (n as number) >= 1)) {
      return void res.status(400).json({ error: "every roll number must be a positive integer" });
    }
    const removed = await database
      .delete(examCodes)
      .where(and(eq(examCodes.testPda, testPda), inArray(examCodes.rollNumber, rollNumbers as number[])))
      .returning({ rollNumber: examCodes.rollNumber });
    return void res.status(200).json({ removed: removed.length });
  }

  if (req.method !== "POST") return void res.status(405).json({ error: "method not allowed" });

  const { codes } = (req.body ?? {}) as { codes?: { rollNumber?: unknown; code?: unknown }[] };
  if (!Array.isArray(codes) || codes.length === 0) {
    return void res.status(400).json({ error: "codes must be a non-empty array" });
  }
  if (codes.length > MAX_EXAM_CODES_PER_CALL) {
    return void res.status(400).json({ error: `at most ${MAX_EXAM_CODES_PER_CALL} codes per call` });
  }

  const rows: { testPda: string; rollNumber: number; codeEncrypted: string }[] = [];
  for (const entry of codes) {
    if (!Number.isInteger(entry.rollNumber) || (entry.rollNumber as number) < 1) {
      return void res.status(400).json({ error: `invalid roll number: ${String(entry.rollNumber)}` });
    }
    if (typeof entry.code !== "string" || !isValidExamCode(entry.code)) {
      // The code itself is never echoed back, even in an error -- these
      // responses end up in logs.
      return void res.status(400).json({ error: `invalid code for roll ${String(entry.rollNumber)}` });
    }
    rows.push({
      testPda,
      rollNumber: entry.rollNumber as number,
      codeEncrypted: encryptExamCode(normalizeExamCode(entry.code)),
    });
  }

  // Do nothing on conflict rather than overwrite. A seat that already has
  // a code has already been registered against the wallet that code
  // derives, so replacing it would strand that registration -- and this
  // endpoint is called again on every retry of a partly-failed batch.
  await database.insert(examCodes).values(rows).onConflictDoNothing({
    target: [examCodes.testPda, examCodes.rollNumber],
  });

  const stored = await database
    .select({ rollNumber: examCodes.rollNumber })
    .from(examCodes)
    .where(eq(examCodes.testPda, testPda));
  res.status(200).json({ stored: rows.length, total: stored.length });
}
