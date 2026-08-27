import type { VercelRequest, VercelResponse } from "@vercel/node";
import { desc, eq } from "drizzle-orm";
import { db } from "../../_db.js";
import { auditLog, testListings } from "../../../src/db/schema.js";
import { requireTeacherWallet } from "../../_auth.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }

  const wallet = requireTeacherWallet(req);
  if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

  const raw = req.query.pda;
  const pda = Array.isArray(raw) ? raw[0] : raw;
  if (!pda) return void res.status(400).json({ error: "missing test pda" });

  const database = db();
  const [listing] = await database.select().from(testListings).where(eq(testListings.testPda, pda)).limit(1);
  if (!listing || listing.createdByWallet !== wallet) {
    res.status(403).json({ error: "you are not the creator of this test" });
    return;
  }

  const rows = await database.select().from(auditLog).where(eq(auditLog.testPda, pda)).orderBy(desc(auditLog.createdAt)).limit(200);
  res.status(200).json(rows);
}
