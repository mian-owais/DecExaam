/**
 * Certificate lookup: a roll number in, a verified result out -- or a
 * specific reason there is none.
 *
 * Runs against the fixture session in resultTestFixture.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { assembleResultTree } from "./resultLeaves.ts";
import { leafHash, publishedRootFromLeaves } from "./merkleResults.ts";
import { lookupCertificate } from "./examCertificates.ts";
import {
  AUTHORITY,
  fakeExam,
  fixtureLeaves,
  PUBLISHED_AT,
  RANGE,
  SESSION_ID,
  studentAddress,
  TEST_NAME,
} from "./resultTestFixture.ts";

const { leaves: events, root } = await fixtureLeaves();
const tree = assembleResultTree(events, events.length, root);
const loadTree = async () => tree;

test("a published student's certificate is read from the verified proof", async () => {
  const got = await lookupCertificate(fakeExam(root).exam, SESSION_ID, 1, RANGE, loadTree);
  assert.equal(got.kind, "ok");
  if (got.kind !== "ok") return;
  assert.equal(got.name, "Student 1");
  assert.equal(got.score, 3);
  assert.equal(got.questionCount, 3);
  assert.equal(got.rollNumber, 1);
  assert.equal(got.testName, TEST_NAME);
  assert.equal(got.sessionId, SESSION_ID);
  assert.equal(got.authority, AUTHORITY);
  assert.equal(got.candidate, studentAddress(1));
  assert.equal(got.issuedAt, PUBLISHED_AT, "issuedAt is the publication time, in unix seconds");
  assert.equal(got.proof.index, 0);
});

test("with no tree supplied it loads and verifies one from the log", async () => {
  // The default path: nothing injected, so the leaves come from the
  // contract's logs and must rebuild the root the session published.
  (globalThis as { localStorage?: unknown }).localStorage = undefined;
  const c = fakeExam(root);
  const got = await lookupCertificate(c.exam, SESSION_ID, 2, RANGE);
  assert.equal(got.kind, "ok");
  assert.equal(c.logQueries(), 1);
  if (got.kind === "ok") assert.equal(got.score, 1);
});

test("each student gets their own result, not a neighbour's", async () => {
  const [a, b] = await Promise.all([1, 2].map((r) => lookupCertificate(fakeExam(root).exam, SESSION_ID, r, RANGE, loadTree)));
  assert.ok(a.kind === "ok" && b.kind === "ok");
  if (a.kind !== "ok" || b.kind !== "ok") return;
  assert.deepEqual([a.score, b.score], [3, 1]);
  assert.deepEqual([a.name, b.name], ["Student 1", "Student 2"]);
});

test("a roll that is not in the tree has no certificate", async () => {
  const got = await lookupCertificate(fakeExam(root).exam, SESSION_ID, 99, RANGE, loadTree);
  assert.equal(got.kind, "no-such-roll");
});

test("a tree with different leaves from what the session published is not vouched for", async () => {
  // A dishonest source hands over a self-consistent tree in which student
  // 2 scored full marks. It has its own valid root -- just not the one in
  // the contract.
  const forgedEvents = events.map((e) => (e.rollNumber === 2 ? { ...e, score: 3 } : e));
  const forgedHashes = forgedEvents.map(leafHash);
  const forgedTree = {
    leaves: forgedEvents,
    hashes: forgedHashes,
    count: forgedEvents.length,
    publishedRoot: publishedRootFromLeaves(forgedHashes),
  };
  assert.notDeepEqual(Array.from(forgedTree.publishedRoot), Array.from(root), "the forgery has its own root");
  await assert.rejects(
    () => lookupCertificate(fakeExam(root).exam, SESSION_ID, 2, RANGE, async () => forgedTree),
    /does not verify against the published root/,
    "student 2 was given a perfect score in the forged tree"
  );
});

test("a log that does not rebuild the published root yields no certificate at all", async () => {
  // The contract's root is something else entirely; the leaves the node
  // serves cannot be made to match it.
  const other = new Uint8Array(32).fill(4);
  (globalThis as { localStorage?: unknown }).localStorage = undefined;
  await assert.rejects(() => lookupCertificate(fakeExam(other).exam, SESSION_ID, 1, RANGE), /published root/);
});

test("a session that has not published has nothing to certify", async () => {
  const got = await lookupCertificate(fakeExam(root, { session: { resultsPublishedAt: 0n } }).exam, SESSION_ID, 1, RANGE, loadTree);
  assert.equal(got.kind, "not-published");
});

test("a missing or closed session is unavailable rather than 'no such roll'", async () => {
  assert.deepEqual(await lookupCertificate(fakeExam(root, { session: null }).exam, SESSION_ID, 1, RANGE, loadTree), {
    kind: "unavailable",
  });
});
