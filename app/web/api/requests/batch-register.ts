import type { VercelRequest, VercelResponse } from "@vercel/node";
import { and, eq } from "drizzle-orm";
import { db } from "../_db.js";
import { auditLog, joinRequests, notifications, testListings } from "../../src/db/schema.js";
import { requireTeacherWallet } from "../_auth.js";
import { parseSessionId, parseTxHash, sameWallet } from "../_ids.js";

// Was 10, tied historically to nothing more than "keep the round-trip count
// small". Raised now that the round-trip count itself is what changed (see
// below) -- 100 keeps the worst case (every item hits the rare not-found/
// already-decided path, 2 round trips each, at CONCURRENCY in flight) well
// under any plausible function timeout, while cutting a 500,000-student
// self-service campaign from 50,000 approval actions down to ~5,000.
const MAX_BATCH = 100;

// How many items' DB work runs concurrently. Neon's HTTP driver has no
// persistent connection to exhaust (each query/batch is its own request to
// Neon's proxy), so this is bounded for the same reason sendInBatches.ts's
// client-side concurrency is: a burst of 100 simultaneous requests is more
// likely to trip a rate limit or just add contention than to finish faster
// than a bounded 8 would.
const CONCURRENCY = 8;

// `txSignature` is per-item: a batch spans many transactions, so each
// student's audit trail should point at the transaction that actually
// registered them. The top-level `txSignature` remains the fallback for
// older clients that only send one.
//
// Both are transaction hashes (`0x` + 64 hex). The field, like the
// `registration_tx_sig` column it lands in, kept the name it had when a
// Solana transaction was identified by its signature.
type Item = { requestId: string; rollNumber: number; txSignature?: string };
type Result = { requestId: string; ok: boolean; error?: string };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    res.status(405).json({ error: "method not allowed" });
    return;
  }

  const rawWallet = requireTeacherWallet(req);
  if (!rawWallet) return void res.status(401).json({ error: "not signed in as a teacher" });

  const {
    testPda: rawTestPda,
    items: rawItems,
    txSignature: rawTxSignature,
  } = (req.body ?? {}) as { testPda?: unknown; items?: Item[]; txSignature?: unknown };
  if (!rawTestPda || !Array.isArray(rawItems) || rawItems.length === 0)
    return void res.status(400).json({ error: "testPda and at least one item are required" });
  if (rawItems.length > MAX_BATCH)
    return void res.status(400).json({ error: `at most ${MAX_BATCH} students can be registered per batch` });
  if (!rawTxSignature) return void res.status(400).json({ error: "the on-chain transaction hash is required" });

  const parsedTestPda = parseSessionId(rawTestPda);
  if (!parsedTestPda) return void res.status(400).json({ error: "testPda must be a session id (0x + 64 hex characters)" });
  const parsedTxSignature = parseTxHash(rawTxSignature);
  if (!parsedTxSignature) return void res.status(400).json({ error: "txSignature must be a transaction hash (0x + 64 hex characters)" });
  // Refused for the whole request, before anything is written, rather than
  // per item: a malformed hash is a client bug that would be in every item
  // alike, and a half-recorded batch is harder to retry than a rejected one.
  const parsedItems: Item[] = [];
  for (const item of rawItems) {
    const itemTx = item?.txSignature === undefined || item.txSignature === null ? undefined : parseTxHash(item.txSignature);
    if (itemTx === null) {
      return void res.status(400).json({ error: "every item's txSignature must be a transaction hash (0x + 64 hex characters)" });
    }
    parsedItems.push({ ...item, txSignature: itemTx });
  }

  // Re-bound as non-optional consts for everything below. TypeScript does
  // not carry the guards above into `processItem` or the worker closure --
  // a hoisted function declaration could, as far as the checker knows, run
  // before them -- so each use inside those was otherwise typed
  // possibly-undefined, which `eq()`/`.length` reject.
  const wallet: string = rawWallet;
  //
  // These are also the normalised forms: session id and hashes lowercased
  // (see api/_ids.ts), so what is stored matches what is looked up.
  const testPda: string = parsedTestPda;
  const items: Item[] = parsedItems;
  const txSignature: string = parsedTxSignature;

  const database = db();
  const [listing] = await database.select().from(testListings).where(eq(testListings.testPda, testPda)).limit(1);
  if (!listing || !sameWallet(listing.createdByWallet, wallet)) return void res.status(403).json({ error: "you are not the creator of this test" });

  /**
   * One item's worth of work, down from the original 4 sequential
   * round-trips to 1 on the common (successful) path:
   *
   *   old: SELECT (check it exists/is pending) -> UPDATE -> INSERT audit -> INSERT notification
   *   new: UPDATE ... WHERE status='pending' RETURNING *  ->  batch([INSERT audit, INSERT notification])
   *
   * The initial SELECT is folded into the UPDATE's own WHERE clause --
   * a conditional update either succeeds and returns the row (so
   * everything the audit/notification inserts need, including studentId,
   * comes back in that same round trip) or matches nothing, which *is*
   * the not-found/already-decided check, just discovered a different way.
   * This also closes a small pre-existing race: two overlapping approval
   * batches touching the same request now can't both pass a "is it still
   * pending" check and then both write -- only one UPDATE can ever match.
   *
   * The audit and notification inserts are batched together via
   * `db.batch()`, which Neon's driver documents as submitting multiple
   * queries "over HTTP as a single... transaction" -- one round trip, and
   * atomic (today's version could leave an audit entry with no matching
   * notification, or vice versa, if the second insert threw; batching
   * removes that gap as a side effect of removing the round trip).
   *
   * The not-found/already-decided path costs one extra round trip (a
   * plain SELECT) to recover the specific reason for the response -- the
   * same two distinct messages ("request not found" vs "request is
   * already X") the old code gave, which a bare 0-rows-updated result
   * can't distinguish on its own. That path was already the cheap one
   * before (a single SELECT, no writes), so this keeps it just as cheap.
   */
  async function processItem(item: Item): Promise<Result> {
    try {
      const [updated] = await database
        .update(joinRequests)
        .set({ status: "approved", decidedAt: new Date(), decidedByWallet: wallet, rollNumber: item.rollNumber, registrationTxSig: item.txSignature ?? txSignature })
        .where(and(eq(joinRequests.id, item.requestId), eq(joinRequests.testPda, testPda), eq(joinRequests.status, "pending")))
        .returning();

      if (!updated) {
        const [existing] = await database
          .select({ status: joinRequests.status })
          .from(joinRequests)
          .where(and(eq(joinRequests.id, item.requestId), eq(joinRequests.testPda, testPda)))
          .limit(1);
        return {
          requestId: item.requestId,
          ok: false,
          error: existing ? `request is already ${existing.status}` : "request not found",
        };
      }

      await database.batch([
        database.insert(auditLog).values({
          actorType: "teacher", actorId: wallet, action: "registered", testPda, studentId: updated.studentId,
          details: { rollNumber: item.rollNumber, txSignature: item.txSignature ?? txSignature },
        }),
        database.insert(notifications).values({
          studentId: updated.studentId,
          message: `You're registered for "${listing.title}" as roll number ${item.rollNumber}.`,
        }),
      ]);

      return { requestId: item.requestId, ok: true };
    } catch (err) {
      return { requestId: item.requestId, ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  // Bounded concurrency, results collected by index -- not push-on-finish
  // -- so the response stays in the same order as `items` regardless of
  // which items happen to finish first.
  const results: Result[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await processItem(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));

  res.status(200).json({ results });
}
