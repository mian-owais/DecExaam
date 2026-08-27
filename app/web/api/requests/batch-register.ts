import type { VercelRequest, VercelResponse } from "@vercel/node";
import { and, eq } from "drizzle-orm";
import { db } from "../_db.js";
import { auditLog, joinRequests, notifications, testListings } from "../../src/db/schema.js";
import { requireTeacherWallet } from "../_auth.js";

const MAX_BATCH = 10;
type Item = { requestId: string; rollNumber: number };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }

  const wallet = requireTeacherWallet(req);
  if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

  const { testPda, items, txSignature } = (req.body ?? {}) as { testPda?: string; items?: Item[]; txSignature?: string };
  if (!testPda || !items || items.length === 0) return void res.status(400).json({ error: "testPda and at least one item are required" });
  if (items.length > MAX_BATCH) return void res.status(400).json({ error: `at most ${MAX_BATCH} students can be registered per batch` });
  if (!txSignature) return void res.status(400).json({ error: "the on-chain transaction signature is required" });

  const database = db();
  const [listing] = await database.select().from(testListings).where(eq(testListings.testPda, testPda)).limit(1);
  if (!listing || listing.createdByWallet !== wallet) return void res.status(403).json({ error: "you are not the creator of this test" });

  const results: { requestId: string; ok: boolean; error?: string }[] = [];
  for (const item of items) {
    try {
      const [request] = await database
        .select()
        .from(joinRequests)
        .where(and(eq(joinRequests.id, item.requestId), eq(joinRequests.testPda, testPda)))
        .limit(1);
      if (!request) {
        results.push({ requestId: item.requestId, ok: false, error: "request not found" });
        continue;
      }
      if (request.status !== "pending") {
        results.push({ requestId: item.requestId, ok: false, error: `request is already ${request.status}` });
        continue;
      }

      await database
        .update(joinRequests)
        .set({ status: "approved", decidedAt: new Date(), decidedByWallet: wallet, rollNumber: item.rollNumber, registrationTxSig: txSignature })
        .where(eq(joinRequests.id, item.requestId));

      await database.insert(auditLog).values({
        actorType: "teacher", actorId: wallet, action: "registered", testPda, studentId: request.studentId,
        details: { rollNumber: item.rollNumber, txSignature },
      });
      await database.insert(notifications).values({
        studentId: request.studentId,
        message: `You're registered for "${listing.title}" as roll number ${item.rollNumber}.`,
      });

      results.push({ requestId: item.requestId, ok: true });
    } catch (err) {
      results.push({ requestId: item.requestId, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }

  res.status(200).json({ results });
}
