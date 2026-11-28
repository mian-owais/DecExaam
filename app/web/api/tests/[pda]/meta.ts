import type { VercelRequest, VercelResponse } from "@vercel/node";
import { eq, sql } from "drizzle-orm";
import { db } from "../../_db.js";
import { creators, rollLabels, testListings } from "../../../src/db/schema.js";
import { requireTeacherWallet } from "../../_auth.js";
import { fetchTestSessionAuthority } from "../../_evm.js";
import { firstParam, parseSessionId, sameWallet } from "../../_ids.js";

type MetaBody = {
  title?: string; creatorOrgName?: string; description?: string; eligibility?: string;
  capacitySeats?: number; allowCancellation?: boolean;
};

const MAX_ROLL_LABEL_LEN = 20;
// Letters, digits, spaces and hyphens -- covers school-style roll numbers
// like "9A-07" or "10 A 23" without opening the door to arbitrary text.
const ROLL_LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{0,19}$/;

type RollLabelEntry = { rollNumber: number; label: string };

/**
 * The `[pda]` path segment is the session id (the contract's bytes32, as
 * `0x` + 64 hex) -- the segment kept its name from the Solana program.
 * Returned lowercase, which is how every `test_pda` column is keyed.
 */
function pdaFromReq(req: VercelRequest): string | null {
  return parseSessionId(firstParam(req.query.pda));
}

/**
 * roll-number display labels for this test, collapsed into the same
 * Vercel Function as the test listing (Hobby plan's 12-function cap
 * leaves no room for a dedicated endpoint) -- routed off `?resource=`
 * rather than `testListings`' own shape, since a label map has nothing in
 * common with marketing metadata.
 */
async function handleRollLabels(req: VercelRequest, res: VercelResponse, pda: string) {
  // Never cached, anywhere. This is small, cheap, and read at the moment a
  // candidate is trying to sit an exam -- a stale copy means their roll
  // number doesn't resolve and they are told they aren't registered.
  // Vercel's default (`public, max-age=0, must-revalidate`) still permits
  // a browser to serve its stored copy when revalidation fails, which on
  // a poor connection is exactly when this is being read.
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    const rows = await db()
      .select({ rollNumber: rollLabels.rollNumber, label: rollLabels.label })
      .from(rollLabels)
      .where(eq(rollLabels.testPda, pda));
    const map: Record<number, string> = {};
    for (const r of rows) map[r.rollNumber] = r.label;
    res.status(200).json(map);
    return;
  }

  if (req.method === "POST") {
    const wallet = requireTeacherWallet(req);
    if (!wallet) return void res.status(401).json({ error: "not signed in as a teacher" });

    const onChainAuthority = await fetchTestSessionAuthority(pda);
    if (!sameWallet(onChainAuthority, wallet)) {
      res.status(403).json({ error: "this wallet is not the on-chain authority for that test" });
      return;
    }

    const body = (req.body ?? {}) as { entries?: RollLabelEntry[] };
    const entries = Array.isArray(body.entries) ? body.entries : [];
    if (entries.length === 0) return void res.status(400).json({ error: "no entries" });

    for (const e of entries) {
      if (typeof e.rollNumber !== "number" || !Number.isInteger(e.rollNumber) || e.rollNumber <= 0) {
        res.status(400).json({ error: `invalid roll number: ${e.rollNumber}` });
        return;
      }
      if (typeof e.label !== "string" || !ROLL_LABEL_RE.test(e.label) || e.label.length > MAX_ROLL_LABEL_LEN) {
        res.status(400).json({ error: `invalid roll label: "${e.label}"` });
        return;
      }
    }

    // One multi-row upsert, not one round trip per label. This was a
    // sequential `for (const e of entries) await ...`, so a 100-student
    // roster meant 100 serialized HTTP round trips to Neon, each holding
    // the compute awake. `excluded` is the row Postgres would have
    // inserted, which is how a multi-row ON CONFLICT updates each
    // conflicting row with its own value rather than one shared literal.
    const updatedAt = new Date();
    await db()
      .insert(rollLabels)
      .values(entries.map((e) => ({ testPda: pda, rollNumber: e.rollNumber, label: e.label, updatedAt })))
      .onConflictDoUpdate({
        target: [rollLabels.testPda, rollLabels.rollNumber],
        set: { label: sql`excluded.label`, updatedAt },
      });
    res.status(200).json({ ok: true });
    return;
  }

  res.status(405).json({ error: "method not allowed" });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const pda = pdaFromReq(req);
  if (!pda) {
    res.status(400).json({ error: "missing or invalid test id" });
    return;
  }

  if (req.query.resource === "rollLabels") {
    await handleRollLabels(req, res, pda);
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
      if (!sameWallet(existing.createdByWallet, wallet)) {
        res.status(403).json({ error: "you are not the creator of this test" });
        return;
      }
    } else {
      const onChainAuthority = await fetchTestSessionAuthority(pda);
      if (!sameWallet(onChainAuthority, wallet)) {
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
