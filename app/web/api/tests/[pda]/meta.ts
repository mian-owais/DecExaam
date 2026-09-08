import type { VercelRequest, VercelResponse } from "@vercel/node";
import { eq } from "drizzle-orm";
import { db } from "../../_db.js";
import { creators, testListings } from "../../../src/db/schema.js";
import { requireTeacherWallet } from "../../_auth.js";
import { fetchTestSessionAuthority } from "../../_solana.js";

type MetaBody = {
  title?: string; creatorOrgName?: string; description?: string; eligibility?: string;
  capacitySeats?: number; allowCancellation?: boolean;
};

function pdaFromReq(req: VercelRequest): string | null {
  const raw = req.query.pda;
  const pda = Array.isArray(raw) ? raw[0] : raw;
  return pda || null;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const pda = pdaFromReq(req);
  if (!pda) {
    res.status(400).json({ error: "missing test pda" });
    return;
  }

  if (req.method === "GET") {
    const [row] = await db().select().from(testListings).where(eq(testListings.testPda, pda)).limit(1);
    if (!row) return void res.status(404).json({ error: "no listing for this test" });
    res.status(200).json(row);
    return;
  }

  if (req.method === "POST") {
    const wallet = requireTeacherWallet(req);
    if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

    const body = (req.body ?? {}) as MetaBody;
    if (!body.title || !body.title.trim()) return void res.status(400).json({ error: "title is required" });

    const database = db();
    const [existing] = await database.select().from(testListings).where(eq(testListings.testPda, pda)).limit(1);

    if (existing) {
      if (existing.createdByWallet !== wallet) {
        res.status(403).json({ error: "you are not the creator of this test" });
        return;
      }
    } else {
      const onChainAuthority = await fetchTestSessionAuthority(pda);
      if (!onChainAuthority || onChainAuthority !== wallet) {
        res.status(403).json({ error: "this wallet is not the on-chain authority for that test" });
        return;
      }
      // First-time publish only -- an already-active creator must keep
      // editing an already-published listing (the `existing` branch
      // above) even if later removed; approval only gates NEW listings,
      // never management of ones that already exist. See creators'
      // schema doc comment and api/auth/[action].ts's creator-* actions.
      const [creator] = await database.select({ status: creators.status }).from(creators).where(eq(creators.wallet, wallet)).limit(1);
      if (!creator || creator.status !== "approved") {
        res.status(403).json({ error: "creator approval is required before publishing a new test listing" });
        return;
      }
    }

    const values = {
      testPda: pda,
      title: body.title.trim(),
      creatorOrgName: body.creatorOrgName?.trim() || null,
      description: body.description?.trim() || null,
      eligibility: body.eligibility?.trim() || null,
      capacitySeats: typeof body.capacitySeats === "number" ? body.capacitySeats : null,
      allowCancellation: body.allowCancellation === false ? "false" : "true",
      createdByWallet: wallet,
    };

    await database.insert(testListings).values(values).onConflictDoUpdate({ target: testListings.testPda, set: values });
    res.status(200).json({ ok: true });
    return;
  }

  res.status(405).json({ error: "method not allowed" });
}
