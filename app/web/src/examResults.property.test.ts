/**
 * How a session's results are found: the class sheet, who a roll number
 * belongs to, and the cache and coalescing around the verified tree.
 *
 * Runs against the fixture session in resultTestFixture.ts, whose leaves
 * are real ABI-encoded logs read back through the production decoder.
 */

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { assembleResultTree, type LeafEvent } from "./resultLeaves.ts";
import { attemptFor, candidateForRoll, loadPublishedTree, rowsFromTree } from "./examResults.ts";
import {
  fakeExam,
  fixtureLeaves,
  networkForbidden,
  PUBLISHED_AT,
  RANGE,
  SESSION_ID,
  studentAddress,
} from "./resultTestFixture.ts";

const { leaves: events, root } = await fixtureLeaves();
const COUNT = events.length;
const tree = assembleResultTree(events, COUNT, root);

test("class rows from the tree carry name, score, and whether they sat it", () => {
  const rows = rowsFromTree(tree);
  assert.deepEqual(
    rows.map((r) => [r.rollNumber, r.name, r.score, r.hasSubmission]),
    [
      [1, "Student 1", 3, true],
      [2, "Student 2", 1, true],
      [3, "Student 3", 0, false],
    ]
  );
  assert.ok(rows.every((r) => r.scored && r.questionCount === 3));
  assert.deepEqual(rows.map((r) => r.timeTakenSeconds), [174, 240, null], "a no-show has no time taken");
});

test("resolves a roll from the live roster first, without touching the log", async () => {
  const live = new Map([[1, studentAddress(1)]]);
  const got = await candidateForRoll(SESSION_ID, 1, {
    owners: async () => live,
    tree: async () => {
      throw new Error("the log must not be read while the record exists");
    },
  });
  assert.equal(got, live.get(1));
});

test("resolves a roll from the tree once the records are closed", async () => {
  for (const leaf of events) {
    const got = await candidateForRoll(SESSION_ID, leaf.rollNumber, {
      owners: async () => new Map(),
      tree: async () => tree,
    });
    assert.equal(got, studentAddress(leaf.rollNumber), `roll ${leaf.rollNumber}`);
  }
});

test("resolves an unknown roll to nothing rather than guessing", async () => {
  const got = await candidateForRoll(SESSION_ID, 999, {
    owners: async () => new Map(),
    tree: async () => tree,
  });
  assert.equal(got, null);
});

/* ------------------------------------------------------------------ */
/* The cache must never be trusted, only verified                      */
/* ------------------------------------------------------------------ */

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
});

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const cacheKey = "decexam:result-tree:evm-v1:" + hex(root);
const serialise = (list: LeafEvent[]) =>
  JSON.stringify(
    list.map((e) => ({ ...e, testSession: hex(e.testSession), candidate: hex(e.candidate), answers: hex(e.answers) }))
  );

test("a fresh load writes the cache, and the next one is served from it with no network", async () => {
  const live = fakeExam(root);
  const first = await loadPublishedTree(live.exam, SESSION_ID, root, COUNT, RANGE);
  assert.equal(first.count, COUNT);
  assert.equal(live.logQueries(), 1);
  assert.ok(store.has(cacheKey), "the verified leaves were cached under their root");

  const second = await loadPublishedTree(networkForbidden, SESSION_ID, root, COUNT, RANGE);
  assert.equal(second.count, COUNT);
  assert.deepEqual(
    second.leaves.map((l) => l.candidateAddress),
    events.map((l) => l.candidateAddress),
    "addresses survive the round trip through storage"
  );
});

test("the block range is only worked out when the cache misses", async () => {
  store.set(cacheKey, serialise(events));
  await loadPublishedTree(networkForbidden, SESSION_ID, root, COUNT, async () => {
    throw new Error("a cache hit must not go looking for block numbers");
  });

  store.clear();
  let asked = 0;
  await loadPublishedTree(fakeExam(root).exam, SESSION_ID, root, COUNT, async () => {
    asked++;
    return RANGE;
  });
  assert.equal(asked, 1);
});

test("a tampered cache entry is NOT served -- it falls through to a refetch", async () => {
  // The attack: edit localStorage to give yourself a better score.
  const tampered = events.map((e, i) => (i === 1 ? { ...e, score: 3 } : e));
  store.set(cacheKey, serialise(tampered));
  await assert.rejects(
    () => loadPublishedTree(networkForbidden, SESSION_ID, root, COUNT, RANGE),
    /NETWORK_TOUCHED/,
    "verification failed, so it went to the network instead of serving the cache"
  );
});

test("a cached address that disagrees with the hashed candidate is not believed", async () => {
  // The leaf hash covers `candidate`, not the convenience `candidateAddress`
  // beside it. Swapping only the latter must not change whose result it is.
  const raw = JSON.parse(serialise(events)) as { candidateAddress: string }[];
  raw[0].candidateAddress = studentAddress(2);
  store.set(cacheKey, JSON.stringify(raw));
  const got = await loadPublishedTree(networkForbidden, SESSION_ID, root, COUNT, RANGE);
  assert.equal(got.leaves[0].candidateAddress, studentAddress(1), "recomputed from the hashed field");
});

test("a truncated or garbage cache entry is ignored, not trusted and not fatal", async () => {
  for (const bad of ["not json", "[]", serialise(events.slice(0, 1))]) {
    store.set(cacheKey, bad);
    await assert.rejects(
      () => loadPublishedTree(networkForbidden, SESSION_ID, root, COUNT, RANGE),
      /NETWORK_TOUCHED/,
      `cache ${JSON.stringify(bad).slice(0, 24)}`
    );
  }
});

test("the cache is keyed by root: a different root never sees this entry", async () => {
  store.set(cacheKey, serialise(events));
  const otherRoot = new Uint8Array(32).fill(5);
  await assert.rejects(
    () => loadPublishedTree(networkForbidden, SESSION_ID, otherRoot, COUNT, RANGE),
    /NETWORK_TOUCHED/
  );
});

/* ------------------------------------------------------------------ */
/* Concurrent callers must share one walk of the log                   */
/* ------------------------------------------------------------------ */

test("simultaneous callers cost ONE log query, not one each", async () => {
  const c = fakeExam(root, { delayMs: 20 });
  const results = await Promise.all(
    Array.from({ length: 5 }, () => loadPublishedTree(c.exam, SESSION_ID, root, COUNT, RANGE))
  );
  assert.equal(results.length, 5);
  assert.equal(c.logQueries(), 1, "five concurrent callers must share a single query");
});

test("a failed load is not remembered: the next caller tries again", async () => {
  const c = fakeExam(root, { failWith: new Error("429 Too Many Requests"), delayMs: 5 });
  await assert.rejects(() => loadPublishedTree(c.exam, SESSION_ID, root, COUNT, RANGE), /429/);
  await assert.rejects(() => loadPublishedTree(c.exam, SESSION_ID, root, COUNT, RANGE), /429/);
  assert.equal(c.logQueries(), 2, "a rate-limited attempt must not pin later callers to its rejection");
});

test("different roots are different loads, so one never answers for another", async () => {
  const c = fakeExam(root, { delayMs: 20 });
  const otherRoot = new Uint8Array(32).fill(9);
  await Promise.allSettled([
    loadPublishedTree(c.exam, SESSION_ID, root, COUNT, RANGE),
    loadPublishedTree(c.exam, SESSION_ID, otherRoot, COUNT, RANGE),
  ]);
  assert.equal(c.logQueries(), 2);
});

/* ------------------------------------------------------------------ */
/* One student's attempt                                               */
/* ------------------------------------------------------------------ */

const published = { resultsPublishedAt: PUBLISHED_AT, resultsRoot: root, resultsCount: COUNT };

test("a published attempt comes from the verified tree, with a certificate", async () => {
  const got = await attemptFor(fakeExam(root).exam, SESSION_ID, published, 2, RANGE);
  assert.deepEqual(got, {
    score: 1,
    hasSubmission: true,
    certificate: { score: 1, questionCount: 3, issuedAt: PUBLISHED_AT },
  });
});

test("a no-show is in the published tree, scored zero, without having sat it", async () => {
  const got = await attemptFor(fakeExam(root).exam, SESSION_ID, published, 3, RANGE);
  assert.equal(got.hasSubmission, false);
  assert.equal(got.certificate?.score, 0);
});

test("a roll that is not in the published tree has no attempt", async () => {
  const got = await attemptFor(fakeExam(root).exam, SESSION_ID, published, 42, RANGE);
  assert.deepEqual(got, { score: null, hasSubmission: false, certificate: null });
});

test("an unpublished session answers from the roster and issues no certificate", async () => {
  const c = fakeExam(root);
  const got = await attemptFor(
    c.exam,
    SESSION_ID,
    { resultsPublishedAt: 0, resultsRoot: new Uint8Array(32), resultsCount: 0 },
    1,
    RANGE
  );
  assert.deepEqual(got, { score: null, hasSubmission: false, certificate: null });
  assert.equal(c.logQueries(), 0, "nothing is published, so there is no log to read");
});
