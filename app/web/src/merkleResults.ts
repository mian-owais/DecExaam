/**
 * Client half of the on-chain results tree.
 *
 * Every byte here has to match `programs/decexam/src/merkle.rs`. The
 * program builds the tree as it scores; this rebuilds it from the leaf
 * list so a certificate can carry a proof, and verifies that proof
 * against the root stored on the session. If the two implementations
 * disagree by one byte, every certificate fails to verify and nobody
 * discovers it until a student tries to prove their result -- long after
 * the submissions have been closed and the leaves are gone from chain
 * state. `merkleResults.property.test.ts` pins both sides to the same
 * vectors for exactly that reason.
 */

import { sha256 } from "@noble/hashes/sha2";

/** Mirrors `merkle::TREE_DEPTH`. */
export const TREE_DEPTH = 16;

/**
 * 2^16 - 1, not 2^16: the frontier has only `TREE_DEPTH` slots, so the
 * append that would carry past the top has nowhere to land. Mirrors
 * `merkle::MAX_LEAVES`, and lands exactly on `u16::MAX`.
 */
export const MAX_LEAVES = (1 << TREE_DEPTH) - 1;

/**
 * Domain bytes. Without them a 64-byte internal node could be presented
 * as a leaf preimage, which is the standard second-preimage attack on a
 * Merkle proof: the verifier cannot tell a node from a leaf.
 */
const LEAF_TAG = 0x00;
const NODE_TAG = 0x01;
const ROOT_TAG = 0x02;

const ANSWERS_DOMAIN = new TextEncoder().encode("DECEXAM_ANS_V2");

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function u16le(value: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value, true);
  return out;
}

function u32le(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}

export function nodeHash(left: Uint8Array, right: Uint8Array): Uint8Array {
  return sha256(concat(new Uint8Array([NODE_TAG]), left, right));
}

/** `zeros[h]` is the root of an empty subtree of height `h`. */
export function zeroHashes(): Uint8Array[] {
  const zeros: Uint8Array[] = [new Uint8Array(32)];
  for (let h = 1; h < TREE_DEPTH; h += 1) {
    zeros.push(nodeHash(zeros[h - 1], zeros[h - 1]));
  }
  return zeros;
}

/** Binds the paper itself: the answers and when each arrived. */
export function answersHash(answers: Uint8Array, timestamps: number[]): Uint8Array {
  return sha256(concat(ANSWERS_DOMAIN, answers, ...timestamps.map(u16le)));
}

export type ResultLeaf = {
  /** Base58 is not used here -- these are raw 32-byte keys. */
  testSession: Uint8Array;
  candidate: Uint8Array;
  rollNumber: number;
  name: string;
  questionCount: number;
  score: number;
  attempted: boolean;
  timeTaken: number;
  answers: Uint8Array;
  timestamps: number[];
};

/**
 * `test_session` is in every leaf so a proof cannot be replayed against
 * a different exam, and `answersHash` is in it so the holder can
 * recompute their own score from the key that stays on chain -- which is
 * what replaces "anyone can read every submission" once the submissions
 * have been reclaimed.
 */
export function leafHash(leaf: ResultLeaf): Uint8Array {
  return sha256(
    concat(
      new Uint8Array([LEAF_TAG]),
      leaf.testSession,
      leaf.candidate,
      u32le(leaf.rollNumber),
      sha256(new TextEncoder().encode(leaf.name)),
      new Uint8Array([leaf.questionCount, leaf.score, leaf.attempted ? 1 : 0]),
      u16le(leaf.timeTaken),
      answersHash(leaf.answers, leaf.timestamps)
    )
  );
}

/** Mirrors `merkle::append`; `count` is the number of leaves before this one. */
export function append(frontier: Uint8Array[], count: number, leaf: Uint8Array): void {
  if (count >= MAX_LEAVES) throw new Error("results tree is full");
  let node: Uint8Array = leaf;
  let size = count + 1;
  for (let h = 0; h < TREE_DEPTH; h += 1) {
    if (size & 1) {
      frontier[h] = node;
      return;
    }
    node = nodeHash(frontier[h], node);
    size >>= 1;
  }
  throw new Error("results tree is full");
}

export function emptyFrontier(): Uint8Array[] {
  return Array.from({ length: TREE_DEPTH }, () => new Uint8Array(32));
}

/** Mirrors `merkle::root`. */
export function treeRoot(frontier: Uint8Array[], count: number): Uint8Array {
  const zeros = zeroHashes();
  let node: Uint8Array = new Uint8Array(32);
  let size = count;
  for (let h = 0; h < TREE_DEPTH; h += 1) {
    node = size & 1 ? nodeHash(frontier[h], node) : nodeHash(node, zeros[h]);
    size >>= 1;
  }
  return node;
}

/**
 * What the session actually stores. The count is mixed in so a root
 * cannot be reinterpreted at a different leaf count -- padding with
 * empty subtrees otherwise leaves the same root valid for several.
 */
export function publishedRoot(root: Uint8Array, count: number): Uint8Array {
  return sha256(concat(new Uint8Array([ROOT_TAG]), root, u16le(count)));
}

/** Builds the whole tree from an ordered leaf list and returns what the chain should hold. */
export function publishedRootFromLeaves(leaves: Uint8Array[]): Uint8Array {
  const frontier = emptyFrontier();
  leaves.forEach((leaf, i) => append(frontier, i, leaf));
  return publishedRoot(treeRoot(frontier, leaves.length), leaves.length);
}

/**
 * The sibling hashes a certificate carries, bottom-up. Needs the full
 * leaf list, which comes from the `results.json` uploaded at publish or,
 * failing that, from the `ResultLeafAppended` events.
 */
export function buildProof(leaves: Uint8Array[], index: number): Uint8Array[] {
  if (index < 0 || index >= leaves.length) throw new Error(`leaf index ${index} out of range`);
  const zeros = zeroHashes();
  let level = leaves.slice();
  const proof: Uint8Array[] = [];
  let at = index;

  for (let h = 0; h < TREE_DEPTH; h += 1) {
    if (level.length % 2 === 1) level.push(zeros[h]);
    const sibling = at % 2 === 0 ? level[at + 1] : level[at - 1];
    proof.push(sibling);
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(nodeHash(level[i], level[i + 1]));
    level = next;
    at >>= 1;
  }
  return proof;
}

/**
 * Verifies a certificate offline: recompute the root from the leaf and
 * its siblings, then compare with what the session published.
 *
 * `count` matters as much as the proof. Without checking it, a leaf from
 * a tree of a different size could verify against a padded root.
 */
export function verifyProof({
  leaf,
  index,
  proof,
  count,
  expectedPublishedRoot,
}: {
  leaf: Uint8Array;
  index: number;
  proof: Uint8Array[];
  count: number;
  expectedPublishedRoot: Uint8Array;
}): boolean {
  if (index < 0 || index >= count) return false;
  if (proof.length !== TREE_DEPTH) return false;

  let node: Uint8Array = leaf;
  let at = index;
  for (const sibling of proof) {
    node = at % 2 === 0 ? nodeHash(node, sibling) : nodeHash(sibling, node);
    at >>= 1;
  }
  return bytesEqual(publishedRoot(node, count), expectedPublishedRoot);
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
