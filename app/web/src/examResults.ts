import { PublicKey, type Connection } from "@solana/web3.js";
import {
  assembleResultTree,
  fetchResultLeafEvents,
  type LeafEvent,
  type ResultTree,
} from "./resultLeaves";
import { listSubmissions } from "./examInstructions";

/**
 * How a v2 session's results are found, before and after its submissions
 * are gone.
 *
 * Two sources, chosen by one fact: whether results have been published.
 *
 *  - **Before publication** the submissions exist, so they are read
 *    directly (cheap, and the only source that reflects scoring in
 *    progress).
 *  - **After publication** the verified Merkle tree is the source, rebuilt
 *    from transaction history. The submissions are not used even while they
 *    still exist, because they stop existing -- `close_candidate` is
 *    permissionless once the dispute window passes -- and a page that works
 *    on day 3 and breaks on day 8 is worse than one that behaves the same
 *    throughout. Using one source for the whole post-publication life also
 *    means the path that matters is the one that is exercised.
 *
 * Node-safe apart from an optional `localStorage` cache, guarded so scripts
 * and tests run without it.
 */

/* ------------------------------------------------------------------ */
/* Persistent cache of the verified tree                               */
/* ------------------------------------------------------------------ */

const CACHE_PREFIX = "decexam:result-tree:v1:";

type StoredEvent = Omit<LeafEvent, "testSession" | "candidate" | "answers"> & {
  testSession: string;
  candidate: string;
  answers: string;
};

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));

function readCache(rootHex: string): LeafEvent[] | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(CACHE_PREFIX + rootHex);
    if (!raw) return null;
    return (JSON.parse(raw) as StoredEvent[]).map((e) => ({
      ...e,
      testSession: fromHex(e.testSession),
      candidate: fromHex(e.candidate),
      answers: fromHex(e.answers),
    }));
  } catch {
    return null;
  }
}

function writeCache(rootHex: string, events: LeafEvent[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    const stored: StoredEvent[] = events.map((e) => ({
      ...e,
      testSession: toHex(e.testSession),
      candidate: toHex(e.candidate),
      answers: toHex(e.answers),
    }));
    localStorage.setItem(CACHE_PREFIX + rootHex, JSON.stringify(stored));
  } catch {
    // Quota, private mode, or no storage: the tree is just rebuilt next time.
  }
}

/**
 * The verified results tree for a published session.
 *
 * Keyed by the published root, which is the right key: the root commits to
 * every leaf, so a cached tree for a root can never be stale, and a
 * different root is by definition a different set of results.
 *
 * **The cache is never trusted.** A cached entry goes through the same
 * `assembleResultTree` check as a freshly fetched one, so a corrupted or
 * hand-edited cache entry fails verification and is refetched rather than
 * served. That is what lets it be a plain localStorage blob with no
 * integrity machinery of its own.
 */
/**
 * Fetches currently in flight, by root.
 *
 * The persistent cache only helps AFTER the first fetch finishes. A single
 * page can ask for the same tree several times at once (identity
 * resolution, the marked paper, the class sheet, the history view), and a
 * second page may be opened while the first is still loading -- each of
 * those would otherwise start its own scan of the whole transaction
 * history. On a rate-limited RPC that is the difference between one burst
 * of requests and several, and it showed up as `429 Too Many Requests`
 * the first time two pages were loaded together. Sharing the in-flight
 * promise makes concurrent callers cost one fetch.
 *
 * Removed when it settles, success or failure: a failure must not be
 * remembered, or one rate-limited attempt would pin every later caller to
 * the same rejection.
 */
const inFlight = new Map<string, Promise<ResultTree>>();

export function loadPublishedTree(
  connection: Connection,
  programId: PublicKey,
  sessionPda: PublicKey,
  publishedRoot: Uint8Array,
  resultsCount: number
): Promise<ResultTree> {
  const key = toHex(publishedRoot);
  const existing = inFlight.get(key);
  if (existing) return existing;

  const pending = loadPublishedTreeUncoalesced(connection, programId, sessionPda, publishedRoot, resultsCount).finally(
    () => inFlight.delete(key)
  );
  inFlight.set(key, pending);
  return pending;
}

async function loadPublishedTreeUncoalesced(
  connection: Connection,
  programId: PublicKey,
  sessionPda: PublicKey,
  publishedRoot: Uint8Array,
  resultsCount: number
): Promise<ResultTree> {
  const rootHex = toHex(publishedRoot);

  const cached = readCache(rootHex);
  if (cached) {
    try {
      return assembleResultTree(cached, resultsCount, publishedRoot);
    } catch {
      // Fails verification: fall through and refetch rather than serve it.
    }
  }

  const events = await fetchResultLeafEvents(connection, programId, sessionPda);
  const tree = assembleResultTree(events, resultsCount, publishedRoot);
  writeCache(rootHex, events);
  return tree;
}

/* ------------------------------------------------------------------ */
/* Resolving a roll number to a wallet                                 */
/* ------------------------------------------------------------------ */

/**
 * Which wallet is roll `rollNumber`'s.
 *
 * The wallet derives from a secret exam code the caller does not hold, so
 * it is read off the chain instead: from the submission accounts while
 * they exist, or from the verified tree once they have been closed.
 *
 * Returns null when it cannot be found, which means "no such roll".
 */
export async function candidateForRoll(
  sessionPda: PublicKey,
  rollNumber: number,
  deps: {
    owners: (session: PublicKey) => Promise<Map<number, PublicKey>>;
    tree: (session: PublicKey) => Promise<ResultTree | null>;
  }
): Promise<PublicKey | null> {
  const owners = await deps.owners(sessionPda);
  const live = owners.get(rollNumber);
  if (live) return live;

  const tree = await deps.tree(sessionPda);
  const leaf = tree?.leaves.find((l) => l.rollNumber === rollNumber);
  return leaf ? new PublicKey(leaf.candidate) : null;
}

/* ------------------------------------------------------------------ */
/* One student's attempt, for the cross-session history                */
/* ------------------------------------------------------------------ */

export type Attempt = {
  score: number | null;
  hasSubmission: boolean;
  certificate: { score: number; questionCount: number; issuedAt: number } | null;
};

/**
 * What a taker's history row shows for a v2 session.
 *
 * Published sessions use the verified tree, for the same reason the results
 * page does: it is identical before and after the submissions are closed,
 * where a live read would work on day 3 and quietly show "no submission" on
 * day 8. If the tree cannot be rebuilt (a pruned RPC history) this falls
 * back to the live submission rather than failing the whole history -- one
 * unrecoverable exam must not blank every other row.
 *
 * The "certificate" is the proven leaf, since v2 has no certificate account.
 */
export async function attemptFor(
  connection: Connection,
  programId: PublicKey,
  sessionPda: PublicKey,
  session: { resultsPublishedAt: { toNumber(): number }; resultsRoot: number[]; resultsCount: number },
  rollNumber: number,
  /** Shared across calls for the same session, so a history with several rolls in one exam reads it once. */
  liveRows?: Map<string, Awaited<ReturnType<typeof listSubmissions>>>
): Promise<Attempt> {
  const publishedAt = session.resultsPublishedAt.toNumber();

  if (publishedAt > 0) {
    try {
      const tree = await loadPublishedTree(
        connection, programId, sessionPda, new Uint8Array(session.resultsRoot), session.resultsCount
      );
      const leaf = tree.leaves.find((l) => l.rollNumber === rollNumber);
      if (!leaf) return { score: null, hasSubmission: false, certificate: null };
      return {
        score: leaf.score,
        hasSubmission: leaf.attempted,
        certificate: { score: leaf.score, questionCount: leaf.questionCount, issuedAt: publishedAt },
      };
    } catch {
      // Fall through to the live read below.
    }
  }

  const key = sessionPda.toBase58();
  let rows = liveRows?.get(key);
  if (!rows) {
    rows = await listSubmissions(connection, sessionPda, programId);
    liveRows?.set(key, rows);
  }
  const row = rows.find((r) => r.rollNumber === rollNumber);
  return { score: row?.scored ? row.score : null, hasSubmission: !!row?.attempted, certificate: null };
}

/* ------------------------------------------------------------------ */
/* The class sheet                                                     */
/* ------------------------------------------------------------------ */

export type ResultClassRow = {
  rollNumber: number;
  name: string;
  score: number | null;
  questionCount: number;
  scored: boolean;
  hasSubmission: boolean;
  timeTakenSeconds: number | null;
};

/** Rows from a verified tree: complete, and the same before and after the submissions are closed. */
export function rowsFromTree(tree: ResultTree): ResultClassRow[] {
  return tree.leaves
    .map((l) => ({
      rollNumber: l.rollNumber,
      name: l.name,
      score: l.score,
      questionCount: l.questionCount,
      scored: true,
      // A leaf exists for every registered student; `attempted` is whether
      // they answered anything or locked, which is what "hasSubmission"
      // means to the sheet (it greys out a no-show).
      hasSubmission: l.attempted,
      timeTakenSeconds: l.timeTaken > 0 ? l.timeTaken : null,
    }))
    .sort((a, b) => a.rollNumber - b.rollNumber);
}

/**
 * Rows from the live submissions, for a session whose results are not
 * published yet. Names come from the roster, which exists alongside them.
 */
export async function rowsFromAccounts(
  connection: Connection,
  programId: PublicKey,
  sessionPda: PublicKey,
  roster: { rollNumber: number; name: string }[],
  questionCount: number
): Promise<ResultClassRow[]> {
  const subs = await listSubmissions(connection, sessionPda, programId);
  const byRoll = new Map(subs.map((s) => [s.rollNumber, s]));
  return roster
    .map((r) => {
      const sub = byRoll.get(r.rollNumber);
      return {
        rollNumber: r.rollNumber,
        name: r.name,
        score: sub?.scored ? sub.score : null,
        questionCount,
        scored: !!sub?.scored,
        // `attempted`, not existence: every registered v2 student has a
        // submission account from registration, no-shows included.
        hasSubmission: !!sub?.attempted,
        timeTakenSeconds: null,
      };
    })
    .sort((a, b) => a.rollNumber - b.rollNumber);
}
