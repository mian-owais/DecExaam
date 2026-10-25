// Offline tests for examResults.ts: how a v2 session's results are found once
// the submissions may be gone, and -- the property most worth pinning --
// that the persistent cache is never trusted.
//
// Uses the same REAL fixture as resultLeaves.property.test.ts (events
// captured from a devnet session, with the root it published).
//
// Run with: npx tsx --test src/examResults.property.test.ts
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { PublicKey, type Connection } from "@solana/web3.js";
import { decodeProgramEvent } from "./accountDecode.ts";
import { assembleResultTree, type LeafEvent } from "./resultLeaves.ts";
import { candidateForRoll, loadPublishedTree, rowsFromTree } from "./examResults.ts";

const FIXTURE = {
  session: "F1Kohh66w8upNVqAYiLGYjvGTKgDmZa4dEQm7mbMR2tM",
  resultsCount: 2,
  rootHex: "cc53d10cf0f62c5364c5b0355ac8e3716dce16ac1a9558b6e7d07227d1663e8b",
  eventInstructionData: [
    "5EWlLlHLmh3L5bMpiCDx0NAY4UymBtDu67mBeBeAutXRXwEq2MFOU4wUwgMPPykGAAABAAAAKOZpiP418O8MG27uH1jYEMXF7cSW6mSjeGvhEdrPmrIJAAAAU3R1ZGVudCAxAwMBrgADAAAAAAECAwAAAK4ArgCuAA==",
    "5EWlLlHLmh3L5bMpiCDx0NAY4UymBtDu67mBeBeAutXRXwEq2MFOU4wUwgMPPykGAQACAAAA12UzkfqEyW3QyjNANz5E8eyc5wNjcffKAT+D+4LosmMJAAAAU3R1ZGVudCAyAQMB8AADAAAAAAD/AwAAAPAA8AAAAA=="
  ],
};

const SESSION = new PublicKey(FIXTURE.session);
const PROGRAM = new PublicKey("6AcZSp7eKWx7hB8QwTpM1MpzCutxq3qwFvkV8JKex6f8");
const root = new Uint8Array(Buffer.from(FIXTURE.rootHex, "hex"));

function eventFrom(b64: string): LeafEvent {
  const raw = Buffer.from(b64, "base64");
  const d = decodeProgramEvent(raw.subarray(8).toString("base64"))!.data as {
    testSession: PublicKey; leafIndex: number; rollNumber: number; candidate: PublicKey; name: string;
    score: number; questionCount: number; attempted: boolean; timeTaken: number;
    answers: Uint8Array | number[]; timestamps: number[];
  };
  return {
    leafIndex: d.leafIndex, testSession: d.testSession.toBytes(), candidate: d.candidate.toBytes(),
    rollNumber: d.rollNumber, name: d.name, questionCount: d.questionCount, score: d.score,
    attempted: d.attempted, timeTaken: d.timeTaken, answers: new Uint8Array(d.answers),
    timestamps: Array.from(d.timestamps, Number),
  };
}

const events = FIXTURE.eventInstructionData.map(eventFrom).sort((a, b) => a.leafIndex - b.leafIndex);
const tree = assembleResultTree(events, FIXTURE.resultsCount, root);

/* ---------------------------- rows ---------------------------- */

test("class rows from the tree carry name, score, and whether they sat it", () => {
  const rows = rowsFromTree(tree);
  assert.deepEqual(rows.map((r) => [r.rollNumber, r.name, r.score]), [
    [1, "Student 1", 3],
    [2, "Student 2", 1],
  ]);
  assert.ok(rows.every((r) => r.scored && r.hasSubmission && r.questionCount === 3));
});

/* ------------------- resolving a roll to a wallet ------------------- */

test("resolves a roll from live submissions first, without touching history", async () => {
  const live = new Map([[1, new PublicKey(events[0].candidate)]]);
  const got = await candidateForRoll(SESSION, 1, {
    owners: async () => live,
    tree: async () => {
      throw new Error("history must not be read while the submission exists");
    },
  });
  assert.ok(got?.equals(live.get(1)!));
});

test("resolves a roll from the tree once the submissions are closed", async () => {
  for (const leaf of events) {
    const got = await candidateForRoll(SESSION, leaf.rollNumber, {
      owners: async () => new Map(),
      tree: async () => tree,
    });
    assert.ok(got?.equals(new PublicKey(leaf.candidate)), `roll ${leaf.rollNumber}`);
  }
});

test("resolves an unknown roll to nothing rather than guessing", async () => {
  const got = await candidateForRoll(SESSION, 999, {
    owners: async () => new Map(),
    tree: async () => tree,
  });
  assert.equal(got, null);
});

/* ----------------- the cache is never trusted ----------------- */

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
});

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const cacheKey = "decexam:result-tree:v1:" + FIXTURE.rootHex;
const serialise = (list: LeafEvent[]) =>
  JSON.stringify(
    list.map((e) => ({ ...e, testSession: hex(e.testSession), candidate: hex(e.candidate), answers: hex(e.answers) }))
  );

/** A connection that fails loudly if anything touches the network. */
const networkForbidden = new Proxy({} as Connection, {
  get: () => () => {
    throw new Error("NETWORK_TOUCHED");
  },
});

test("a valid cache entry is served without any network call", async () => {
  store.set(cacheKey, serialise(events));
  const got = await loadPublishedTree(networkForbidden, PROGRAM, SESSION, root, FIXTURE.resultsCount);
  assert.equal(got.count, FIXTURE.resultsCount);
});

test("a tampered cache entry is NOT served -- it falls through to a refetch", async () => {
  // Change a score in the stored copy. Served as-is this would show a
  // student a result that is not on chain.
  const tampered = events.map((e, i) => (i === 1 ? { ...e, score: 3 } : e));
  store.set(cacheKey, serialise(tampered));

  await assert.rejects(
    () => loadPublishedTree(networkForbidden, PROGRAM, SESSION, root, FIXTURE.resultsCount),
    /NETWORK_TOUCHED/,
    "verification failed, so it went to the network instead of serving the cache"
  );
});

test("a truncated or garbage cache entry is ignored, not trusted and not fatal", async () => {
  for (const bad of ["not json", "[]", serialise(events.slice(0, 1))]) {
    store.set(cacheKey, bad);
    await assert.rejects(
      () => loadPublishedTree(networkForbidden, PROGRAM, SESSION, root, FIXTURE.resultsCount),
      /NETWORK_TOUCHED/,
      `cache ${JSON.stringify(bad).slice(0, 24)}`
    );
  }
});

test("the cache is keyed by root: a different root never sees this entry", async () => {
  store.set(cacheKey, serialise(events));
  const otherRoot = new Uint8Array(32).fill(5);
  await assert.rejects(
    () => loadPublishedTree(networkForbidden, PROGRAM, SESSION, otherRoot, FIXTURE.resultsCount),
    /NETWORK_TOUCHED/
  );
});

/* ----------------- concurrent callers share one fetch ----------------- */

/**
 * A connection that counts how many times the history is scanned, and can
 * be made to fail. `getSignaturesForAddress` is the first call of any scan,
 * so its count is the number of scans started.
 */
function countingConnection(opts: { fail?: boolean } = {}) {
  let scans = 0;
  const conn = {
    getSignaturesForAddress: async () => {
      scans++;
      // Yield, so that overlapping callers really do overlap.
      await new Promise((r) => setTimeout(r, 20));
      if (opts.fail) throw new Error("429 Too Many Requests");
      return [];
    },
    getTransaction: async () => null,
  } as unknown as Connection;
  return { conn, scans: () => scans };
}

test("simultaneous callers cost ONE scan of the history, not one each", async () => {
  const c = countingConnection();
  // No events come back, so assembly fails for all of them -- which is fine:
  // what is under test is how many scans were started.
  const results = await Promise.allSettled(
    Array.from({ length: 5 }, () => loadPublishedTree(c.conn, PROGRAM, SESSION, root, FIXTURE.resultsCount))
  );
  assert.equal(results.length, 5);
  assert.equal(c.scans(), 1, "five concurrent callers must share a single scan");
});

test("a failed load is not remembered: the next caller tries again", async () => {
  const c = countingConnection({ fail: true });
  await assert.rejects(() => loadPublishedTree(c.conn, PROGRAM, SESSION, root, FIXTURE.resultsCount), /429/);
  await assert.rejects(() => loadPublishedTree(c.conn, PROGRAM, SESSION, root, FIXTURE.resultsCount), /429/);
  assert.equal(c.scans(), 2, "a rate-limited attempt must not pin later callers to its rejection");
});

test("different roots are different loads, so one never answers for another", async () => {
  const c = countingConnection();
  const otherRoot = new Uint8Array(32).fill(9);
  await Promise.allSettled([
    loadPublishedTree(c.conn, PROGRAM, SESSION, root, FIXTURE.resultsCount),
    loadPublishedTree(c.conn, PROGRAM, SESSION, otherRoot, FIXTURE.resultsCount),
  ]);
  assert.equal(c.scans(), 2);
});
