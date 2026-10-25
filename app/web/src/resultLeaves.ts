import type { Connection, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { decodeProgramEvent } from "./accountDecode";
import {
  buildProof,
  bytesEqual,
  leafHash,
  publishedRootFromLeaves,
  verifyProof,
  type ResultLeaf,
} from "./merkleResults";

/**
 * Recovers a v2 session's result leaves from the chain, and turns them into
 * proofs.
 *
 * ## Why events, and why they are the only source that works
 *
 * `publish_results` writes one 32-byte root. The leaves behind it -- each
 * student's answers, timestamps, name and score -- live in the submission
 * accounts, which `close_candidate` destroys once the dispute window has
 * passed, and which **anyone** may close, permissionlessly. After that the
 * root is all that remains on chain, and a root alone proves nothing.
 *
 * Each leaf is also emitted as a `ResultLeafAppended` event when it is
 * scored, so the chain's own history is the durable copy. And the events
 * are not merely a convenient backup: they are the *only* place the leaf's
 * **index** is recorded. A proof needs the leaves in the order they were
 * appended, which is the order `score_submission_v2` happened to execute --
 * and scoring is sent as concurrent chunks, so that order cannot be
 * recovered from the submissions, from the roster, or from anything the
 * browser that ran the scoring knew. `leaf_index` in the event is the
 * ground truth.
 *
 * ## Why this reads inner instructions
 *
 * The event is emitted with `emit_cpi!`, deliberately: ten of them in one
 * transaction would be ~7.5 KB of base64 program log, close enough to the
 * 10 KB truncation limit to lose leaves. So it is a self-CPI, which lands
 * in `meta.innerInstructions`, never in a `Program data:` log line.
 * Anchor's `EventParser` -- and so `fetchSessionEvents` in solana.ts -- only
 * reads logs, and silently returns nothing for these. That is the failure
 * this module exists to avoid: not an error, just an empty result that
 * looks like "no leaves".
 *
 * Node-safe on purpose (no `import.meta.env`): scripts/verifyV2Lifecycle.ts
 * checks this against a real session on devnet, which is the only test that
 * can establish the decoder reads what the program actually wrote.
 */

/**
 * `sha256("anchor:event")[..8]`. Anchor puts this at the front of the data
 * of an event-CPI instruction. Not exported by the TypeScript package, so
 * it is written out; the live-chain check in verifyV2Lifecycle.ts is what
 * would catch it being wrong.
 */
const EVENT_IX_TAG = new Uint8Array([0xe4, 0x45, 0xa5, 0x2e, 0x51, 0xcb, 0x9a, 0x1d]);

export type LeafEvent = ResultLeaf & { leafIndex: number };

/** Lists signatures touching `address`, newest first, following pagination to the end. */
async function allSignatures(connection: Connection, address: PublicKey): Promise<string[]> {
  const PAGE = 1000;
  const out: string[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await connection.getSignaturesForAddress(address, { limit: PAGE, before });
    for (const s of page) if (s.err === null) out.push(s.signature);
    if (page.length < PAGE) return out;
    before = page[page.length - 1].signature;
  }
}

function startsWith(data: Uint8Array, prefix: Uint8Array): boolean {
  if (data.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (data[i] !== prefix[i]) return false;
  return true;
}

/** A small worker pool: the history can be hundreds of transactions and the RPC is rate-limited. */
async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Every `ResultLeafAppended` event for a session, read from transaction
 * history, deduplicated and sorted by `leafIndex`.
 *
 * Does NOT check that the result is complete or correct -- that is
 * `assembleResultTree`'s job, against the root the session published.
 * Keeping the two apart means a history that has been pruned by the RPC
 * node yields an incomplete list that fails verification loudly, rather
 * than a decoder that has to guess whether it saw everything.
 */
export async function fetchResultLeafEvents(
  connection: Connection,
  programId: PublicKey,
  sessionPda: PublicKey
): Promise<LeafEvent[]> {
  // Scoring transactions carry `test_session`, so its history is the set to
  // search. (The results accumulator would be narrower, but it is closed at
  // publish and its address then has no account to anchor a lookup on.)
  const signatures = await allSignatures(connection, sessionPda);

  const found = await mapPool(signatures, 4, async (signature) => {
    const tx = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (!tx?.meta) return [] as LeafEvent[];

    const keys = tx.transaction.message.getAccountKeys({
      accountKeysFromLookups: tx.meta.loadedAddresses ?? undefined,
    });
    const events: LeafEvent[] = [];

    for (const group of tx.meta.innerInstructions ?? []) {
      for (const ix of group.instructions) {
        const program = keys.get(ix.programIdIndex);
        if (!program || !program.equals(programId)) continue;

        const data = bs58.decode(ix.data);
        if (!startsWith(data, EVENT_IX_TAG)) continue;

        const decoded = decodeProgramEvent(Buffer.from(data.subarray(EVENT_IX_TAG.length)).toString("base64"));
        if (!decoded || decoded.name !== "resultLeafAppended") continue;

        const e = decoded.data as {
          testSession: PublicKey;
          leafIndex: number;
          rollNumber: number;
          candidate: PublicKey;
          name: string;
          score: number;
          questionCount: number;
          attempted: boolean;
          timeTaken: number;
          answers: Uint8Array | number[];
          timestamps: number[];
        };
        // A session's history could in principle include another session's
        // leaves (a batch is per-transaction, not per-session), so check.
        if (!e.testSession.equals(sessionPda)) continue;

        events.push({
          leafIndex: e.leafIndex,
          testSession: e.testSession.toBytes(),
          candidate: e.candidate.toBytes(),
          rollNumber: e.rollNumber,
          name: e.name,
          questionCount: e.questionCount,
          score: e.score,
          attempted: e.attempted,
          timeTaken: e.timeTaken,
          answers: new Uint8Array(e.answers),
          timestamps: Array.from(e.timestamps, Number),
        });
      }
    }
    return events;
  });

  const byIndex = new Map<number, LeafEvent>();
  for (const e of found.flat()) if (!byIndex.has(e.leafIndex)) byIndex.set(e.leafIndex, e);
  return [...byIndex.values()].sort((a, b) => a.leafIndex - b.leafIndex);
}

export type ResultTree = {
  /** Leaves in append order, so `leaves[i]` is leaf index `i`. */
  leaves: LeafEvent[];
  hashes: Uint8Array[];
  count: number;
  publishedRoot: Uint8Array;
};

export class ResultTreeError extends Error {
  constructor(
    message: string,
    readonly reason: "incomplete" | "root-mismatch"
  ) {
    super(message);
    this.name = "ResultTreeError";
  }
}

/**
 * Checks recovered leaves against what the session published, and returns
 * them as a tree ready to produce proofs.
 *
 * Verifies two things, because each catches a different way the history
 * can be wrong:
 *
 *  1. **Contiguous from zero and exactly `resultsCount` long.** An RPC node
 *     that has pruned old transactions returns a prefix or a gap, not an
 *     error. Without this, a proof built from the surviving leaves would
 *     simply fail verification later with no hint why.
 *  2. **The rebuilt root equals the published one.** The strongest check:
 *     it is not enough that every leaf decoded -- the whole set must hash
 *     to the root the program computed. This is also what would catch the
 *     client's leaf encoding drifting from the program's (merkle.rs).
 *
 * Throws rather than returning a partial tree: a proof against a tree known
 * to be wrong is worse than no proof, because it looks like evidence.
 */
export function assembleResultTree(
  events: LeafEvent[],
  resultsCount: number,
  publishedRoot: Uint8Array
): ResultTree {
  if (events.length !== resultsCount) {
    throw new ResultTreeError(
      `found ${events.length} of ${resultsCount} results in transaction history -- the RPC node may have ` +
        `pruned older transactions`,
      "incomplete"
    );
  }
  for (let i = 0; i < events.length; i++) {
    if (events[i].leafIndex !== i) {
      throw new ResultTreeError(
        `result history has a gap: expected leaf ${i}, found leaf ${events[i].leafIndex}`,
        "incomplete"
      );
    }
  }

  const hashes = events.map(leafHash);
  const rebuilt = publishedRootFromLeaves(hashes);
  if (!bytesEqual(rebuilt, publishedRoot)) {
    throw new ResultTreeError(
      "the recovered results do not hash to the published root -- they cannot be used to prove anything",
      "root-mismatch"
    );
  }
  return { leaves: events, hashes, count: events.length, publishedRoot };
}

export type ResultProof = {
  leaf: LeafEvent;
  index: number;
  proof: Uint8Array[];
  count: number;
  publishedRoot: Uint8Array;
};

/** The proof for one student, found by roll number, or null if they are not in the tree. */
export function proofForRoll(tree: ResultTree, rollNumber: number): ResultProof | null {
  const index = tree.leaves.findIndex((l) => l.rollNumber === rollNumber);
  if (index === -1) return null;
  return {
    leaf: tree.leaves[index],
    index,
    proof: buildProof(tree.hashes, index),
    count: tree.count,
    publishedRoot: tree.publishedRoot,
  };
}

/** Verifies a proof against the root a session published. Offline: no RPC. */
export function verifyResultProof(p: ResultProof, expectedPublishedRoot: Uint8Array): boolean {
  return verifyProof({
    leaf: leafHash(p.leaf),
    index: p.index,
    proof: p.proof,
    count: p.count,
    expectedPublishedRoot,
  });
}
