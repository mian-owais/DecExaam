// Offline regression tests for result-leaf recovery (resultLeaves.ts).
//
// The fixture below is REAL: the two event-CPI instructions emitted when a
// devnet session (verified end to end by scripts/verifyV2Lifecycle.ts) scored
// its two students, captured from that session's transaction history along
// with the root it published. So these tests pin the decoder to bytes the
// program actually wrote -- not to bytes this file's author imagined it
// writes, which is the failure mode that makes an event decoder look correct
// until the first real exam.
//
// What they establish, offline:
//   - the 8-byte event-CPI tag is stripped and the rest decodes
//   - fields come out camelCase (a coder built from the raw JSON IDL gives
//     snake_case, and every field would be undefined without any error)
//   - the recovered leaves hash to the published root
//   - a proof is bound to its leaf, and to the tree size
//
// Run with: npx tsx --test src/resultLeaves.property.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { decodeProgramEvent } from "./accountDecode.ts";
import {
  assembleResultTree,
  proofForRoll,
  ResultTreeError,
  verifyResultProof,
  type LeafEvent,
} from "./resultLeaves.ts";

const FIXTURE = {
  session: "F1Kohh66w8upNVqAYiLGYjvGTKgDmZa4dEQm7mbMR2tM",
  resultsCount: 2,
  rootHex: "cc53d10cf0f62c5364c5b0355ac8e3716dce16ac1a9558b6e7d07227d1663e8b",
  eventInstructionData: [
    "5EWlLlHLmh3L5bMpiCDx0NAY4UymBtDu67mBeBeAutXRXwEq2MFOU4wUwgMPPykGAAABAAAAKOZpiP418O8MG27uH1jYEMXF7cSW6mSjeGvhEdrPmrIJAAAAU3R1ZGVudCAxAwMBrgADAAAAAAECAwAAAK4ArgCuAA==",
    "5EWlLlHLmh3L5bMpiCDx0NAY4UymBtDu67mBeBeAutXRXwEq2MFOU4wUwgMPPykGAQACAAAA12UzkfqEyW3QyjNANz5E8eyc5wNjcffKAT+D+4LosmMJAAAAU3R1ZGVudCAyAQMB8AADAAAAAAD/AwAAAPAA8AAAAA=="
  ],
};

const EVENT_IX_TAG_LENGTH = 8;
const root = new Uint8Array(Buffer.from(FIXTURE.rootHex, "hex"));

/** Mirrors what fetchResultLeafEvents does to one inner instruction. */
function eventFrom(instructionDataBase64: string): LeafEvent {
  const raw = Buffer.from(instructionDataBase64, "base64");
  const decoded = decodeProgramEvent(raw.subarray(EVENT_IX_TAG_LENGTH).toString("base64"));
  assert.ok(decoded, "the event decoded");
  assert.equal(decoded.name, "resultLeafAppended");
  const e = decoded.data as {
    testSession: PublicKey; leafIndex: number; rollNumber: number; candidate: PublicKey; name: string;
    score: number; questionCount: number; attempted: boolean; timeTaken: number;
    answers: Uint8Array | number[]; timestamps: number[];
  };
  return {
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
  };
}

const events = FIXTURE.eventInstructionData.map(eventFrom).sort((a, b) => a.leafIndex - b.leafIndex);

test("real event-CPI bytes decode, camelCase, with the right values", () => {
  assert.equal(events.length, FIXTURE.resultsCount);
  assert.deepEqual(events.map((e) => e.leafIndex), [0, 1]);
  assert.deepEqual(events.map((e) => e.name), ["Student 1", "Student 2"]);
  assert.deepEqual(events.map((e) => e.score), [3, 1]);
  assert.ok(events.every((e) => e.questionCount === 3));
  assert.equal(new PublicKey(events[0].testSession).toBase58(), FIXTURE.session);
  // Student 2 left Q3 blank: 0xFF is the program's "unanswered" byte.
  assert.deepEqual(Array.from(events[1].answers), [0, 0, 0xff]);
  assert.deepEqual(Array.from(events[0].answers), [0, 1, 2]);
});

test("the recovered leaves hash to the published root", () => {
  const tree = assembleResultTree(events, FIXTURE.resultsCount, root);
  assert.equal(tree.count, 2);
});

test("a proof verifies, and is bound to its own leaf", () => {
  const tree = assembleResultTree(events, FIXTURE.resultsCount, root);
  for (const roll of [1, 2]) {
    const proof = proofForRoll(tree, roll);
    assert.ok(proof, `roll ${roll} is in the tree`);
    assert.ok(verifyResultProof(proof, root));

    // Every field of the leaf is committed, so changing any one must fail.
    assert.ok(!verifyResultProof({ ...proof, leaf: { ...proof.leaf, score: proof.leaf.score + 1 } }, root), "score");
    assert.ok(!verifyResultProof({ ...proof, leaf: { ...proof.leaf, name: proof.leaf.name + "x" } }, root), "name");
    assert.ok(!verifyResultProof({ ...proof, leaf: { ...proof.leaf, rollNumber: proof.leaf.rollNumber + 1 } }, root), "roll");
    assert.ok(
      !verifyResultProof({ ...proof, leaf: { ...proof.leaf, answers: new Uint8Array([9, 9, 9]) } }, root),
      "answers"
    );
  }
});

test("a proof is bound to the tree size and position", () => {
  const tree = assembleResultTree(events, FIXTURE.resultsCount, root);
  const proof = proofForRoll(tree, 1)!;
  assert.ok(!verifyResultProof({ ...proof, count: proof.count + 1 }, root), "count");
  assert.ok(!verifyResultProof({ ...proof, index: proof.index + 1 }, root), "index");
});

test("a proof does not verify against another session's root", () => {
  const tree = assembleResultTree(events, FIXTURE.resultsCount, root);
  const proof = proofForRoll(tree, 1)!;
  assert.ok(!verifyResultProof(proof, new Uint8Array(32).fill(7)));
});

test("a missing roll is not in the tree", () => {
  const tree = assembleResultTree(events, FIXTURE.resultsCount, root);
  assert.equal(proofForRoll(tree, 99), null);
});

/**
 * Pruned history yields a prefix or a gap, not an error. Each must fail
 * assembly loudly, rather than producing a tree whose proofs fail later
 * with no hint of why.
 */
test("incomplete or inconsistent history is refused, not guessed at", () => {
  assert.throws(
    () => assembleResultTree(events.slice(0, 1), FIXTURE.resultsCount, root),
    (e: unknown) => e instanceof ResultTreeError && e.reason === "incomplete",
    "a missing event"
  );
  assert.throws(
    () => assembleResultTree([events[1], { ...events[1], leafIndex: 2 }], 2, root),
    (e: unknown) => e instanceof ResultTreeError && e.reason === "incomplete",
    "a gap in the indexes"
  );
  assert.throws(
    () => assembleResultTree(events, FIXTURE.resultsCount, new Uint8Array(32)),
    (e: unknown) => e instanceof ResultTreeError && e.reason === "root-mismatch",
    "leaves that do not hash to the published root"
  );
  assert.throws(
    () =>
      assembleResultTree(
        [events[0], { ...events[1], score: events[1].score + 1 }],
        FIXTURE.resultsCount,
        root
      ),
    (e: unknown) => e instanceof ResultTreeError && e.reason === "root-mismatch",
    "a tampered leaf"
  );
});
