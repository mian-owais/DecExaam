/**
 * Result leaves, proofs and certificates on the EVM.
 *
 * The EVM counterpart of resultLeaves.ts. The tree, the leaf format and
 * the proofs are `merkleResults.ts`, unchanged. What changes is where the
 * leaves come from: on Solana they were dug out of inner instructions
 * across a session's whole transaction history; here each one is an
 * ordinary `ResultLeafAppended` log, indexed by session id, fetched with
 * `eth_getLogs`.
 *
 * As before, the events are not just a backup. Once `closeCandidate` has
 * deleted the papers they are the only copy of a leaf's preimage, and
 * they are the only place a leaf's index is recorded.
 */

import type { DecExam } from "./generated/typechain";
import { addressWord, fromHex, sessionIdBytes, toHex } from "./encoding";
import {
  buildProof,
  bytesEqual,
  leafHash,
  publishedRootFromLeaves,
  verifyProof,
  TREE_DEPTH,
  type ResultLeaf,
} from "../merkleResults";

export type EvmLeaf = ResultLeaf & {
  leafIndex: number;
  /** The candidate as an address; `candidate` holds the same value as the 32-byte leaf field. */
  candidateAddress: string;
};

/**
 * Runs a log query over `[fromBlock, toBlock]` in windows of at most
 * `maxRange` blocks. Public RPC endpoints cap the span of one
 * `eth_getLogs` call (2048 blocks on Fuji) and answer a wider one with an
 * error, not a partial result.
 */
export async function queryInWindows<T>(
  fromBlock: number,
  toBlock: number,
  maxRange: number,
  query: (from: number, to: number) => Promise<T[]>
): Promise<T[]> {
  const out: T[] = [];
  for (let from = fromBlock; from <= toBlock; from += maxRange) {
    const to = Math.min(toBlock, from + maxRange - 1);
    out.push(...(await query(from, to)));
  }
  return out;
}

/**
 * Every `ResultLeafAppended` for a session, deduplicated and sorted by
 * leaf index. Does not check completeness: that is `assembleResultTree`'s
 * job, against the root the session published.
 *
 * `fromBlock` should be the contract's deploy block (or the block the
 * answer key was revealed in, if known: no leaf can precede it).
 */
export async function fetchResultLeaves(
  exam: DecExam,
  sessionId: string,
  range: { fromBlock: number; toBlock?: number; maxLogRange: number }
): Promise<EvmLeaf[]> {
  const provider = exam.runner?.provider;
  if (!provider) throw new Error("the contract handle has no provider");
  // At least `fromBlock`, so a stale head can never produce an empty range.
  const toBlock = range.toBlock ?? Math.max(range.fromBlock, await provider.getBlockNumber());
  const filter = exam.filters.ResultLeafAppended(sessionId);
  // When the caller did not pin an upper bound, the last window ends at
  // "latest" rather than at the number just read. A provider may hand
  // back a block number it cached a moment ago, and a log in a block
  // newer than that would otherwise be silently left out.
  const openEnded = range.toBlock === undefined;
  const logs = await queryInWindows(range.fromBlock, toBlock, range.maxLogRange, (from, to) =>
    exam.queryFilter(filter, from, openEnded && to === toBlock ? "latest" : to)
  );

  const session = sessionIdBytes(sessionId);
  const byIndex = new Map<number, EvmLeaf>();
  for (const log of logs) {
    const a = log.args;
    const leafIndex = Number(a.leafIndex);
    if (byIndex.has(leafIndex)) continue;
    byIndex.set(leafIndex, {
      leafIndex,
      testSession: session,
      candidate: addressWord(a.candidate),
      candidateAddress: a.candidate,
      rollNumber: Number(a.rollNumber),
      name: a.name,
      questionCount: Number(a.questionCount),
      score: Number(a.score),
      attempted: a.attempted,
      timeTaken: Number(a.timeTaken),
      answers: fromHex(a.answers),
      timestamps: a.timestamps.map(Number),
    });
  }
  return [...byIndex.values()].sort((x, y) => x.leafIndex - y.leafIndex);
}

export type EvmResultTree = {
  /** Leaves in append order, so `leaves[i]` is leaf index `i`. */
  leaves: EvmLeaf[];
  hashes: Uint8Array[];
  count: number;
  publishedRoot: Uint8Array;
};

export class EvmResultTreeError extends Error {
  constructor(
    message: string,
    readonly reason: "incomplete" | "root-mismatch"
  ) {
    super(message);
    this.name = "EvmResultTreeError";
  }
}

/**
 * Checks recovered leaves against what the session published and returns
 * a tree ready to produce proofs. Throws rather than returning a partial
 * tree: a proof against a tree known to be wrong looks like evidence.
 */
export function assembleResultTree(leaves: EvmLeaf[], resultsCount: number, publishedRoot: Uint8Array): EvmResultTree {
  if (leaves.length !== resultsCount) {
    throw new EvmResultTreeError(
      `found ${leaves.length} of ${resultsCount} results in the event log; widen the block range searched`,
      "incomplete"
    );
  }
  leaves.forEach((leaf, i) => {
    if (leaf.leafIndex !== i) {
      throw new EvmResultTreeError(`result log has a gap: expected leaf ${i}, found leaf ${leaf.leafIndex}`, "incomplete");
    }
  });
  const hashes = leaves.map(leafHash);
  if (!bytesEqual(publishedRootFromLeaves(hashes), publishedRoot)) {
    throw new EvmResultTreeError(
      "the recovered results do not hash to the published root; they cannot be used to prove anything",
      "root-mismatch"
    );
  }
  return { leaves, hashes, count: leaves.length, publishedRoot };
}

export type EvmResultProof = {
  leaf: EvmLeaf;
  index: number;
  proof: Uint8Array[];
  count: number;
  publishedRoot: Uint8Array;
};

/** The proof for one student, found by roll number, or null if they are not in the tree. */
export function proofForRoll(tree: EvmResultTree, rollNumber: number): EvmResultProof | null {
  const index = tree.leaves.findIndex((l) => l.rollNumber === rollNumber);
  if (index === -1) return null;
  return {
    leaf: tree.leaves[index],
    index,
    proof: buildProof(tree.hashes, index),
    count: tree.count,
    publishedRoot: tree.publishedRoot,
  };
}

/** Verifies a proof offline, with no RPC call. */
export function verifyResultProof(p: EvmResultProof, expectedPublishedRoot: Uint8Array): boolean {
  return verifyProof({
    leaf: leafHash(p.leaf),
    index: p.index,
    proof: p.proof,
    count: p.count,
    expectedPublishedRoot,
  });
}

/**
 * Verifies the same proof against the contract's own stored root, by
 * calling `verifyResult`. Independent of this file's hashing of the tree
 * levels: the contract recomputes them.
 */
export function verifyResultOnChain(exam: DecExam, sessionId: string, p: EvmResultProof): Promise<boolean> {
  if (p.proof.length !== TREE_DEPTH) return Promise.resolve(false);
  return exam.verifyResult(sessionId, toHex(leafHash(p.leaf)), p.index, p.proof.map(toHex));
}

/** Fetch, check and assemble in one call: what the results and certificate pages need. */
export async function loadResultTree(
  exam: DecExam,
  sessionId: string,
  range: { fromBlock: number; toBlock?: number; maxLogRange: number }
): Promise<EvmResultTree> {
  const session = await exam.getSession(sessionId);
  if (session.resultsPublishedAt === 0n) {
    throw new EvmResultTreeError("results have not been published for this session", "incomplete");
  }
  const leaves = await fetchResultLeaves(exam, sessionId, range);
  return assembleResultTree(leaves, Number(session.resultsCount), fromHex(session.resultsRoot));
}
