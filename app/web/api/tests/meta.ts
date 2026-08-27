import type { VercelRequest, VercelResponse } from "@vercel/node";
import { db } from "../_db.js";
import { testListings } from "../../src/db/schema.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }
  const rows = await db().select().from(testListings);
  res.status(200).json(rows);
}
