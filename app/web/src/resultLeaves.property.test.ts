/**
 * Result leaves, from contract log to verified proof.
 *
 * The leaves here are not typed in by hand: resultTestFixture.ts encodes
 * each as a `ResultLeafAppended` log with the contract's own ABI, and
 * they are read back through `fetchResultLeafEvents`, the function the
 * results and certificate pages call. So a field decoded in the wrong
 * order, or an address put into the 32-byte candidate field the wrong
 * way round, breaks these tests the way it would break a certificate.
 *
 * What a real chain adds on top -- that the contract hashes a leaf the
 * same way this client does -- is pinned by evm.property.test.ts and by
 * scripts/verifyEvmLifecycle.ts against a live node.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assembleResultTree,
  fetchResultLeafEvents,
  proofForRoll,
  verifyResultProof,
  ResultTreeError,
} from "./resultLeaves.ts";
import { addressWord, sessionIdBytes } from "./evm/encoding.ts";
import { fakeExam, fixtureLeaves, RANGE, SESSION_ID, studentAddress } from "./resultTestFixture.ts";

const { leaves: events, root } = await fixtureLeaves();
const COUNT = events.length;

test("logs decode into leaves with the right values, in append order", () => {
  assert.deepEqual(events.map((e) => e.leafIndex), [0, 1, 2]);
  assert.deepEqual(events.map((e) => e.name), ["Student 1", "Student 2", "Student 3"]);
  assert.deepEqual(events.map((e) => e.score), [3, 1, 0]);
  assert.deepEqual(events.map((e) => e.attempted), [true, true, false]);
  assert.ok(events.every((e) => e.questionCount === 3));
  assert.deepEqual(Array.from(events[0].answers), [0, 1, 2]);
  assert.deepEqual(Array.from(events[1].answers), [0, 0, 0xff]);
  assert.deepEqual(events[1].timestamps, [240, 240, 0]);
});

test("the session and candidate go into the leaf in their 32-byte forms", () => {
  for (const e of events) {
    assert.deepEqual(Array.from(e.testSession), Array.from(sessionIdBytes(SESSION_ID)));
    assert.equal(e.candidateAddress, studentAddress(e.rollNumber));
    assert.deepEqual(Array.from(e.candidate), Array.from(addressWord(e.candidateAddress)), "left-padded address");
  }
});

test("the same leaf logged twice is kept once", async () => {
  // A window boundary that is queried inclusively on both sides, or a
  // provider that retries, hands the same log back twice.
  const { exam } = fakeExam(root);
  const real = exam.queryFilter.bind(exam);
  (exam as unknown as { queryFilter: unknown }).queryFilter = async (...args: Parameters<typeof real>) => {
    const logs = await real(...args);
    return [...logs, ...logs];
  };
  const got = await fetchResultLeafEvents(exam, SESSION_ID, RANGE);
  assert.equal(got.length, COUNT);
});

test("the recovered leaves hash to the published root", () => {
  const tree = assembleResultTree(events, COUNT, root);
  assert.equal(tree.count, COUNT);
});

test("a proof verifies, and is bound to its own leaf", () => {
  const tree = assembleResultTree(events, COUNT, root);
  for (const roll of [1, 2, 3]) {
    const proof = proofForRoll(tree, roll);
    assert.ok(proof, `roll ${roll} is in the tree`);
    assert.ok(verifyResultProof(proof, root));
    // Change anything the certificate states and it must stop verifying.
    assert.ok(!verifyResultProof({ ...proof, leaf: { ...proof.leaf, score: proof.leaf.score + 1 } }, root), "score");
    assert.ok(!verifyResultProof({ ...proof, leaf: { ...proof.leaf, name: proof.leaf.name + "x" } }, root), "name");
    assert.ok(!verifyResultProof({ ...proof, leaf: { ...proof.leaf, rollNumber: proof.leaf.rollNumber + 1 } }, root), "roll");
    assert.ok(
      !verifyResultProof({ ...proof, leaf: { ...proof.leaf, answers: new Uint8Array([9, 9, 9]) } }, root),
      "answers"
    );
    assert.ok(
      !verifyResultProof({ ...proof, leaf: { ...proof.leaf, candidate: addressWord(studentAddress(99)) } }, root),
      "candidate"
    );
  }
});

test("a proof is bound to the tree size and position", () => {
  const tree = assembleResultTree(events, COUNT, root);
  const proof = proofForRoll(tree, 1)!;
  assert.ok(!verifyResultProof({ ...proof, count: proof.count + 1 }, root), "count");
  assert.ok(!verifyResultProof({ ...proof, index: proof.index + 1 }, root), "index");
});

test("a proof does not verify against another session's root", () => {
  const tree = assembleResultTree(events, COUNT, root);
  const proof = proofForRoll(tree, 1)!;
  assert.ok(!verifyResultProof(proof, new Uint8Array(32).fill(7)));
});

test("a missing roll is not in the tree", () => {
  const tree = assembleResultTree(events, COUNT, root);
  assert.equal(proofForRoll(tree, 99), null);
});

test("incomplete or inconsistent history is refused, not guessed at", () => {
  assert.throws(
    () => assembleResultTree(events.slice(0, 1), COUNT, root),
    (e: unknown) => e instanceof ResultTreeError && e.reason === "incomplete",
    "a missing event"
  );
  assert.throws(
    () => assembleResultTree([events[0], events[1], { ...events[2], leafIndex: 3 }], COUNT, root),
    (e: unknown) => e instanceof ResultTreeError && e.reason === "incomplete",
    "a gap in the indexes"
  );
  assert.throws(
    () => assembleResultTree(events, COUNT, new Uint8Array(32)),
    (e: unknown) => e instanceof ResultTreeError && e.reason === "root-mismatch",
    "leaves that do not hash to the published root"
  );
  assert.throws(
    () => assembleResultTree([events[0], { ...events[1], score: events[1].score + 1 }, events[2]], COUNT, root),
    (e: unknown) => e instanceof ResultTreeError && e.reason === "root-mismatch",
    "a tampered leaf"
  );
});
