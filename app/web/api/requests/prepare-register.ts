import type { VercelRequest, VercelResponse } from "@vercel/node";
import { eq, inArray } from "drizzle-orm";
import { db } from "../_db.js";
import { joinRequests, students, testListings } from "../../src/db/schema.js";
import { requireTeacherWallet } from "../_auth.js";
import { decryptId, onChainCnicHash } from "../_crypto.js";
import { fetchNextRollNumber } from "../_solana.js";

// Mirrors batch-register.ts's MAX_BATCH -- kept in sync manually since
// they're two separate serverless functions with no shared config module
// (see api/_solana.ts's own comment on why cross-function code isn't
// imported here either). This endpoint itself scales fine at any
// reasonable batch size already: fetchNextRollNumber below runs once per
// call regardless of item count, and the rest is one batched SELECT plus
// synchronous per-item decryption -- no per-item network round trip to
// begin with, so nothing here needed changing to support a larger batch.
const MAX_BATCH = 100;

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }

  const wallet = requireTeacherWallet(req);
  if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

  const { testPda, requestIds } = (req.body ?? {}) as { testPda?: string; requestIds?: string[] };
  if (!testPda || !requestIds || requestIds.length === 0) {
    return void res.status(400).json({ error: "testPda and at least one requestId are required" });
  }
  if (requestIds.length > MAX_BATCH) return void res.status(400).json({ error: `at most ${MAX_BATCH} students can be registered per batch` });

  const database = db();
  const [listing] = await database.select().from(testListings).where(eq(testListings.testPda, testPda)).limit(1);
  if (!listing || listing.createdByWallet !== wallet) return void res.status(403).json({ error: "you are not the creator of this test" });

  const rows = await database
    .select({
      requestId: joinRequests.id,
      status: joinRequests.status,
      testPda: joinRequests.testPda,
      studentId: students.id,
      fullName: students.fullName,
      idNumberEncrypted: students.idNumberEncrypted,
    })
    .from(joinRequests)
    .innerJoin(students, eq(joinRequests.studentId, students.id))
    .where(inArray(joinRequests.id, requestIds));

  const byId = new Map(rows.map((r) => [r.requestId, r]));
  const invalid = requestIds.filter((id) => {
    const r = byId.get(id);
    return !r || r.testPda !== testPda || r.status !== "pending";
  });
  if (invalid.length > 0) {
    return void res.status(409).json({ error: "one or more selected requests are no longer pending", requestIds: invalid });
  }

  const startRoll = await fetchNextRollNumber(testPda);
  const items = requestIds.map((id, i) => {
    const r = byId.get(id)!;
    return {
      requestId: r.requestId,
      studentId: r.studentId,
      fullName: r.fullName,
      cnicHash: onChainCnicHash(decryptId(r.idNumberEncrypted)),
      rollNumber: startRoll + i,
    };
  });

  res.status(200).json({ items });
}
