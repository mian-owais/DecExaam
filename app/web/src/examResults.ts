import type { DecExam } from "./evm/generated/typechain";
import { addressFromWord } from "./evm/encoding";
import {
  assembleResultTree,
  fetchResultLeafEvents,
  type LeafEvent,
  type LogRange,
  type ResultTree,
} from "./resultLeaves";
import { listSubmissions, type SubmissionRow } from "./examInstructions";

/**
 * How a session's results are found, before and after its candidate
 * records are gone.
 *
 * Two sources, chosen by one fact: whether results have been published.
 *
 *  - **Before publication** the records exist, so the roster is read
 *    directly (cheap, and the only source that reflects scoring in
 *    progress).
 *  - **After publication** the verified Merkle tree is the source, rebuilt
 *    from the event log. The records are not used even while they still
 *    exist, because they stop existing -- `closeCandidate` is
 *    permissionless once the dispute window passes -- and a page that works
 *    on day 3 and breaks on day 8 is worse than one that behaves the same
 *    throughout. Using one source for the whole post-publication life also
 *    means the path that matters is the one that is exercised.
 *
 * Node-safe apart from an optional `localStorage` cache, guarded so scripts
 * and tests run without it. The contract handle and the block range are
 * arguments: pages pass `readExam` and `() => resultLogRange(session)`
 * from chain.ts.
 */

/* ------------------------------------------------------------------ */
/* Persistent cache of the verified tree                               */
/* ------------------------------------------------------------------ */

/**
 * Keyed by the published root, which is what makes caching safe at all.
 *
 * A published root is immutable -- results cannot be republished -- so the
 * set of leaves that hash to it never changes. And nothing is trusted on
 * the way back out: a cached entry is re-assembled and re-verified against
 * the root exactly as a fresh fetch would be, so a tampered or truncated
 * entry is not served, it is discarded and refetched. A poisoned cache can
 * cost a refetch; it cannot produce a wrong result.
 *
 * The prefix carries the chain family: a leaf cached by the Solana build
 * has a different candidate encoding and must never be read by this one.
 */
const CACHE_PREFIX = "decexam:result-tree:evm-v1:";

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
    return (JSON.parse(raw) as StoredEvent[]).map((e) => {
      const candidate = fromHex(e.candidate);
      return {
        ...e,
        testSession: fromHex(e.testSession),
        candidate,
        // Recomputed from the hashed field rather than trusted from the
        // entry: the address shown must be the one the proof covers.
        candidateAddress: addressFromWord(candidate),
        answers: fromHex(e.answers),
      };
    });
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
    // Quota or a disabled store: the cache is an optimisation, never a
    // requirement.
  }
}

/** A block range, or a way to work one out. The function form is only called on a cache miss. */
export type LogRangeSource = LogRange | (() => Promise<LogRange>);

/**
 * In-flight loads, keyed by published root.
 *
 * The localStorage cache above only helps once a load has *finished*. Two
 * callers that both miss it at the same moment would each walk the log
 * for the same answer. The results page mounts several consumers of one
 * tree at once (the class sheet, a student's own row, the certificate
 * check), and the history view asks once per test -- on a public RPC that
 * multiplication is the difference between a page that loads and one
 * that is rate-limited.
 *
 * A rejected load is removed, so a transient failure is not remembered.
 */
const inFlight = new Map<string, Promise<ResultTree>>();

/**
 * The verified tree for a published session.
 *
 * Reads the cache first; a hit costs no network at all. The published
 * root and count come from the caller's session read, so one `getSession`
 * call already tells the caller everything needed to check the cache.
 * Simultaneous callers for the same root share one load.
 *
 * Throws `ResultTreeError` if the leaves found do not make up the
 * published tree: a partial or mismatched tree is never returned.
 */
export function loadPublishedTree(
  exam: DecExam,
  sessionId: string,
  publishedRoot: Uint8Array,
  resultsCount: number,
  range: LogRangeSource
): Promise<ResultTree> {
  const key = toHex(publishedRoot);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const pending = loadPublishedTreeUncoalesced(exam, sessionId, publishedRoot, resultsCount, range).finally(() =>
    inFlight.delete(key)
  );
  inFlight.set(key, pending);
  return pending;
}

async function loadPublishedTreeUncoalesced(
  exam: DecExam,
  sessionId: string,
  publishedRoot: Uint8Array,
  resultsCount: number,
  range: LogRangeSource
): Promise<ResultTree> {
  const rootHex = toHex(publishedRoot);
  const cached = readCache(rootHex);
  if (cached) {
    try {
      // Verified on the way out, never trusted.
      return assembleResultTree(cached, resultsCount, publishedRoot);
    } catch {
      // Stale, truncated or tampered. Fall through and refetch.
    }
  }
  const events = await fetchResultLeafEvents(exam, sessionId, typeof range === "function" ? await range() : range);
  const tree = assembleResultTree(events, resultsCount, publishedRoot);
  writeCache(rootHex, events);
  return tree;
}

/* ------------------------------------------------------------------ */
/* Who a roll number belongs to                                        */
/* ------------------------------------------------------------------ */

/**
 * The address of the wallet registered under a roll number.
 *
 * The roster answers while the candidate records exist. After they are
 * closed the only remaining record is the leaf, which carries the
 * candidate, so the tree answers instead. Both sources are injected:
 * `owners` is rollNumber.ts's `listSubmissionOwners`, `tree` loads the
 * published tree or resolves null if there is none.
 */
export async function candidateForRoll(
  sessionId: string,
  rollNumber: number,
  deps: {
    owners: (sessionId: string) => Promise<Map<number, string>>;
    tree: (sessionId: string) => Promise<ResultTree | null>;
  }
): Promise<string | null> {
  const owners = await deps.owners(sessionId);
  const live = owners.get(rollNumber);
  if (live) return live;
  const tree = await deps.tree(sessionId);
  const leaf = tree?.leaves.find((l) => l.rollNumber === rollNumber);
  return leaf ? leaf.candidateAddress : null;
}

/* ------------------------------------------------------------------ */
/* One student's result                                                */
/* ------------------------------------------------------------------ */

export type Attempt = {
  /** Null until scored. */
  score: number | null;
  /** Whether the student sat the paper at all (as opposed to a registered no-show). */
  hasSubmission: boolean;
  /** Present once results are published and the student's leaf verifies. */
  certificate: { score: number; questionCount: number; issuedAt: number } | null;
};

/** What `attemptFor` needs of a session: the three published-results fields. */
export type PublishedFields = { resultsPublishedAt: number; resultsRoot: Uint8Array; resultsCount: number };

/**
 * One student's attempt at a test.
 *
 * `liveRows` is an optional per-call cache so resolving many attempts in
 * the same test reads its roster once, not once per student.
 */
export async function attemptFor(
  exam: DecExam,
  sessionId: string,
  session: PublishedFields,
  rollNumber: number,
  range: LogRangeSource,
  liveRows?: Map<string, SubmissionRow[]>
): Promise<Attempt> {
  const publishedAt = session.resultsPublishedAt;
  if (publishedAt > 0) {
    try {
      const tree = await loadPublishedTree(exam, sessionId, session.resultsRoot, session.resultsCount, range);
      const leaf = tree.leaves.find((l) => l.rollNumber === rollNumber);
      if (!leaf) return { score: null, hasSubmission: false, certificate: null };
      return {
        score: leaf.score,
        hasSubmission: leaf.attempted,
        certificate: { score: leaf.score, questionCount: leaf.questionCount, issuedAt: publishedAt },
      };
    } catch {
      // The log could not be read or did not verify. Fall back to the
      // live roster, which still answers until the records are closed.
    }
  }

  const key = sessionId.toLowerCase();
  let rows = liveRows?.get(key);
  if (!rows) {
    rows = await listSubmissions(exam, sessionId);
    liveRows?.set(key, rows);
  }
  const row = rows.find((r) => r.rollNumber === rollNumber);
  return { score: row?.scored ? row.score : null, hasSubmission: !!row?.attempted, certificate: null };
}

/* ------------------------------------------------------------------ */
/* The whole class                                                     */
/* ------------------------------------------------------------------ */

/** One student's line on the class result sheet. */
export type ResultClassRow = {
  rollNumber: number;
  name: string;
  /** Null until scored. */
  score: number | null;
  questionCount: number;
  scored: boolean;
  /** Whether the student sat the paper at all. */
  hasSubmission: boolean;
  /** Seconds from the exam's start to the student's last answer; null before publication or for a no-show. */
  timeTakenSeconds: number | null;
};

/** The class sheet from a verified tree. Complete by construction: the tree has every registered student. */
export function rowsFromTree(tree: ResultTree): ResultClassRow[] {
  return tree.leaves
    .map((l) => ({
      rollNumber: l.rollNumber,
      name: l.name,
      score: l.score,
      questionCount: l.questionCount,
      scored: true,
      hasSubmission: l.attempted,
      timeTakenSeconds: l.timeTaken > 0 ? l.timeTaken : null,
    }))
    .sort((a, b) => a.rollNumber - b.rollNumber);
}

/**
 * The class sheet before publication, from the live roster. One roster
 * read supplies names and scores alike, where the Solana version needed
 * the registrations and the submissions separately.
 */
export async function rowsFromAccounts(exam: DecExam, sessionId: string, questionCount: number): Promise<ResultClassRow[]> {
  const rows = await listSubmissions(exam, sessionId);
  return rows.map((r) => ({
    rollNumber: r.rollNumber,
    name: r.name,
    score: r.scored ? r.score : null,
    questionCount,
    scored: r.scored,
    hasSubmission: r.attempted,
    timeTakenSeconds: null,
  }));
}
