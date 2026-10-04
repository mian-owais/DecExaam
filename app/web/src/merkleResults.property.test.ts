import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { sha256 } from "@noble/hashes/sha2";
import {
  answersHash,
  append,
  buildProof,
  emptyFrontier,
  leafHash,
  nodeHash,
  publishedRoot,
  publishedRootFromLeaves,
  toHex,
  treeRoot,
  verifyProof,
  zeroHashes,
  MAX_LEAVES,
  TREE_DEPTH,
} from "./merkleResults";

/**
 * The cross-language vectors.
 *
 * Produced by `cargo test --lib merkle::tests::print_vectors -- --ignored
 * --nocapture` and pinned here. This is the only check that the client
 * and the program agree: everything else in this file would pass just as
 * happily against a self-consistent but wrong implementation, and the
 * failure mode is silent -- certificates stop verifying, and nobody finds
 * out until a student tries, by which time the submissions have been
 * reclaimed and the leaves are gone from chain state.
 */
const RUST = {
  zeroHash1: "ae0798d0ecaed2b778eddebf18f071a561c53658c05e76cedecc27cafbdbc577",
  node: "b331da6ec49d4547d9942a6727e5123f69bed5a0b97ac171cfbfd6201431fcfa",
  answers: "6d15880755a66e84ebecd033ad1ec255d99c4d3dfd1577ae18e371ba6f25038b",
  leaf: "f42dd8354f5c46fc616a350724225a19c8f30145eddf6f723e10d9fd996a2caa",
  root5: "43862dfe9e4bd65436232a07d69255d3a4c4dc52486afc73e752de940ad7ba5c",
  published5: "6a7c6d6b21877ae7c9a384345742d93b1b5940c7828038416ac1bf2cb4e6f83f",
};

const filled = (byte: number) => new Uint8Array(32).fill(byte);

/** sha256(u32le(i)) -- the leaf the Rust vector test uses. */
function vectorLeaf(i: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, i, true);
  return sha256(buf);
}

test("node hashing matches the program byte for byte", () => {
  assert.equal(toHex(nodeHash(filled(1), filled(2))), RUST.node);
});

test("empty-subtree roots match the program", () => {
  assert.equal(toHex(zeroHashes()[1]), RUST.zeroHash1);
  assert.equal(toHex(zeroHashes()[0]), "00".repeat(32));
  assert.equal(zeroHashes().length, TREE_DEPTH);
});

test("the answers hash matches the program", () => {
  assert.equal(toHex(answersHash(new Uint8Array([0, 1, 2]), [10, 20, 30])), RUST.answers);
});

test("a result leaf matches the program", () => {
  assert.equal(
    toHex(
      leafHash({
        testSession: filled(3),
        candidate: filled(4),
        rollNumber: 21,
        name: "Alice",
        questionCount: 3,
        score: 2,
        attempted: true,
        timeTaken: 30,
        answers: new Uint8Array([0, 1, 2]),
        timestamps: [10, 20, 30],
      })
    ),
    RUST.leaf
  );
});

test("the tree root and published root match the program at five leaves", () => {
  const frontier = emptyFrontier();
  const leaves: Uint8Array[] = [];
  for (let i = 0; i < 5; i += 1) {
    const leaf = vectorLeaf(i);
    append(frontier, i, leaf);
    leaves.push(leaf);
  }
  assert.equal(toHex(treeRoot(frontier, 5)), RUST.root5);
  assert.equal(toHex(publishedRoot(treeRoot(frontier, 5), 5)), RUST.published5);
  assert.equal(toHex(publishedRootFromLeaves(leaves)), RUST.published5);
});

/* --------------------------------------------------------------------- */
/* Proofs                                                                 */
/* --------------------------------------------------------------------- */

test("every leaf in a tree proves against the published root", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 40 }), (n) => {
      const leaves = Array.from({ length: n }, (_, i) => vectorLeaf(i));
      const root = publishedRootFromLeaves(leaves);
      for (let i = 0; i < n; i += 1) {
        assert.ok(
          verifyProof({
            leaf: leaves[i],
            index: i,
            proof: buildProof(leaves, i),
            count: n,
            expectedPublishedRoot: root,
          }),
          `leaf ${i} of ${n} failed to verify`
        );
      }
    })
  );
});

test("a tampered leaf, sibling or index fails", () => {
  const leaves = Array.from({ length: 7 }, (_, i) => vectorLeaf(i));
  const root = publishedRootFromLeaves(leaves);
  const proof = buildProof(leaves, 3);
  const good = { leaf: leaves[3], index: 3, proof, count: 7, expectedPublishedRoot: root };

  assert.ok(verifyProof(good));
  assert.ok(!verifyProof({ ...good, leaf: vectorLeaf(99) }), "changed leaf");
  assert.ok(!verifyProof({ ...good, index: 4 }), "changed index");
  assert.ok(
    !verifyProof({ ...good, proof: [filled(9), ...proof.slice(1)] }),
    "changed sibling"
  );
  assert.ok(!verifyProof({ ...good, proof: proof.slice(0, -1) }), "truncated proof");
});

/**
 * The count is mixed into the published root precisely so a leaf from a
 * differently sized tree cannot be passed off against a padded one.
 */
test("a proof does not carry to a tree of a different size", () => {
  const seven = Array.from({ length: 7 }, (_, i) => vectorLeaf(i));
  const eight = [...seven, vectorLeaf(7)];
  const proof = buildProof(seven, 2);

  assert.ok(
    verifyProof({
      leaf: seven[2],
      index: 2,
      proof,
      count: 7,
      expectedPublishedRoot: publishedRootFromLeaves(seven),
    })
  );
  assert.ok(
    !verifyProof({
      leaf: seven[2],
      index: 2,
      proof,
      count: 8,
      expectedPublishedRoot: publishedRootFromLeaves(eight),
    }),
    "a 7-leaf proof must not verify against an 8-leaf root"
  );
});

test("an index at or beyond the count is refused", () => {
  const leaves = Array.from({ length: 4 }, (_, i) => vectorLeaf(i));
  const root = publishedRootFromLeaves(leaves);
  assert.ok(
    !verifyProof({ leaf: leaves[0], index: 4, proof: buildProof(leaves, 0), count: 4, expectedPublishedRoot: root })
  );
  assert.ok(
    !verifyProof({ leaf: leaves[0], index: -1, proof: buildProof(leaves, 0), count: 4, expectedPublishedRoot: root })
  );
});

/**
 * The domain bytes exist to stop an internal node being presented as a
 * leaf. If leaf and node hashing ever shared a preimage format, a proof
 * could be forged from a node.
 */
test("a node hash is never a valid leaf hash of the same bytes", () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), (a, b) => {
      const node = nodeHash(filled(a), filled(b));
      const asLeaf = leafHash({
        testSession: filled(a),
        candidate: filled(b),
        rollNumber: 0,
        name: "",
        questionCount: 0,
        score: 0,
        attempted: false,
        timeTaken: 0,
        answers: new Uint8Array(),
        timestamps: [],
      });
      assert.notEqual(toHex(node), toHex(asLeaf));
    })
  );
});

test("the capacity bound matches the program", () => {
  assert.equal(MAX_LEAVES, 65535);
  const frontier = emptyFrontier();
  assert.throws(() => append(frontier, MAX_LEAVES, vectorLeaf(0)), /full/);
});

test("building a proof for a leaf that is not there throws", () => {
  const leaves = [vectorLeaf(0), vectorLeaf(1)];
  assert.throws(() => buildProof(leaves, 2), /out of range/);
  assert.throws(() => buildProof(leaves, -1), /out of range/);
});
