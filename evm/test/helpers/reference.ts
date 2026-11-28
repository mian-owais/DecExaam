import { createHash } from "node:crypto";

/**
 * A reference implementation of every hash the contract computes, written
 * against Node's own SHA-256 rather than against the contract.
 *
 * It mirrors `programs/decexam/src/merkle.rs` and
 * `app/web/src/merkleResults.ts`. The vectors in `RUST_VECTORS` were
 * printed by the Rust program itself, so a test that checks this file
 * against them and the contract against this file ties all three together.
 */

export const TREE_DEPTH = 16;
export const MAX_LEAVES = (1 << TREE_DEPTH) - 1;
export const UNANSWERED = 0xff;

/** `cargo test --lib merkle::tests::print_vectors -- --ignored --nocapture` */
export const RUST_VECTORS = {
  zeroHash1: "ae0798d0ecaed2b778eddebf18f071a561c53658c05e76cedecc27cafbdbc577",
  node: "b331da6ec49d4547d9942a6727e5123f69bed5a0b97ac171cfbfd6201431fcfa",
  answers: "6d15880755a66e84ebecd033ad1ec255d99c4d3dfd1577ae18e371ba6f25038b",
  leaf: "f42dd8354f5c46fc616a350724225a19c8f30145eddf6f723e10d9fd996a2caa",
  root5: "43862dfe9e4bd65436232a07d69255d3a4c4dc52486afc73e752de940ad7ba5c",
  published5: "6a7c6d6b21877ae7c9a384345742d93b1b5940c7828038416ac1bf2cb4e6f83f",
};

/** programs/decexam/tests/answer_key_commitment.rs (produced by plain Python sha256). */
export const COMMITMENT_VECTORS = {
  empty: "d48e9c85949f1cb9a7924d6e6623b8409d29f2e3c730e8d024dd948ae90c7af0",
  two: "8a2c47d5c4b733e1d714a02420788d8f2f0563d1603ac0498b1b85b11e09c9d2",
  four: "ce43ef14d31dec07e0607ec231b59da6c8d195041e19e96b233e969e8711a049",
  max: "1f5f342c9c5f1867dd8a5be4b9a9efca608691d8988e33b91ceb75acc9fd1303",
  highestByte: "d107b8ae6f8ad91e727f23ddbd221c3c2e447ff32c370b810772b07a1714913f",
  twoSaltB: "f06970fa614760c3e57b48072b13fca69f12e93e2a46615611a53caf7689f16a",
};

export function sha256(...parts: Uint8Array[]): Uint8Array {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
}

export const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
export const hex0x = (b: Uint8Array) => `0x${hex(b)}`;
export const fromHex = (s: string) => new Uint8Array(Buffer.from(s.replace(/^0x/, ""), "hex"));
export const filled = (byte: number, length = 32) => new Uint8Array(length).fill(byte);

export function u16le(v: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, v, true);
  return out;
}

export function u32le(v: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, v, true);
  return out;
}

/** An EVM address in the 32-byte slot a Solana pubkey occupied: left-padded. */
export function addressWord(address: string): Uint8Array {
  const out = new Uint8Array(32);
  out.set(fromHex(address), 12);
  return out;
}

export const nodeHash = (l: Uint8Array, r: Uint8Array) => sha256(new Uint8Array([0x01]), l, r);

export function zeroHashes(): Uint8Array[] {
  const zeros = [new Uint8Array(32)];
  for (let h = 1; h < TREE_DEPTH; h += 1) zeros.push(nodeHash(zeros[h - 1], zeros[h - 1]));
  return zeros;
}

export function answersHash(answers: Uint8Array, timestamps: number[]): Uint8Array {
  return sha256(new TextEncoder().encode("DECEXAM_ANS_V2"), answers, ...timestamps.map(u16le));
}

export type ResultLeaf = {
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

export function leafHash(l: ResultLeaf): Uint8Array {
  return sha256(
    new Uint8Array([0x00]),
    l.testSession,
    l.candidate,
    u32le(l.rollNumber),
    sha256(new TextEncoder().encode(l.name)),
    new Uint8Array([l.questionCount, l.score, l.attempted ? 1 : 0]),
    u16le(l.timeTaken),
    answersHash(l.answers, l.timestamps)
  );
}

export const publishedRoot = (root: Uint8Array, count: number) => sha256(new Uint8Array([0x02]), root, u16le(count));

/** The slow, obvious root: pad every level with the empty-subtree root and hash upward. */
export function naiveRoot(leaves: Uint8Array[]): Uint8Array {
  const zeros = zeroHashes();
  let level = leaves.slice();
  for (let h = 0; h < TREE_DEPTH; h += 1) {
    if (level.length % 2 === 1) level.push(zeros[h]);
    if (level.length === 0) level.push(zeros[h], zeros[h]);
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(nodeHash(level[i], level[i + 1]));
    level = next;
  }
  return level[0];
}

export const publishedRootFromLeaves = (leaves: Uint8Array[]) => publishedRoot(naiveRoot(leaves), leaves.length);

export function buildProof(leaves: Uint8Array[], index: number): Uint8Array[] {
  const zeros = zeroHashes();
  let level = leaves.slice();
  const proof: Uint8Array[] = [];
  let at = index;
  for (let h = 0; h < TREE_DEPTH; h += 1) {
    if (level.length % 2 === 1) level.push(zeros[h]);
    proof.push(at % 2 === 0 ? level[at + 1] : level[at - 1]);
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(nodeHash(level[i], level[i + 1]));
    level = next;
    at >>= 1;
  }
  return proof;
}

/** sha256("DECEXAM_KEY_V2" || u32le(len) || key || salt) */
export function answerKeyCommitment(key: Uint8Array, salt: Uint8Array): Uint8Array {
  return sha256(new TextEncoder().encode("DECEXAM_KEY_V2"), u32le(key.length), key, salt);
}

/** `(0..n).map(|i| i % 4)`, the Rust tests' sample key. */
export const sampleKey = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 4);

/** sha256(u32le(i)), the leaf the Rust vector test uses. */
export const vectorLeaf = (i: number) => sha256(u32le(i));
