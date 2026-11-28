import type { DecExam } from "./evm/generated/typechain";
import { proofForRoll, verifyResultProof, type ResultProof, type ResultTree } from "./resultLeaves";
import { loadPublishedTree, type LogRangeSource } from "./examResults";
import { toSessionAccount } from "./sessionShape";

/**
 * Certificate lookup.
 *
 * There is no certificate record. A certificate is a Merkle proof that a
 * leaf -- (session, candidate, roll, name, score, answers, timestamps) --
 * is in the tree whose root the session published. This resolves a roll
 * number to that proof and verifies it against the root stored in the
 * contract.
 *
 * The verification is the point. Scores and names come from the event
 * log, which is served by an RPC node, and an RPC node can lie; the root
 * comes from contract state. Checking one against the other means a
 * dishonest or broken node can make a certificate *unavailable*, but
 * cannot make a false one verify. (The page can go one step further and
 * have the contract recompute the proof itself: `verifyResultOnChain`
 * with the `proof` returned here.)
 *
 * Node-safe: the contract handle and block range are arguments.
 */

export type CertificateLookup =
  /** The session does not exist, or has been closed. */
  | { kind: "unavailable" }
  /** The session exists but has not published results. */
  | { kind: "not-published" }
  /** Results are published, and this roll number is not in them. */
  | { kind: "no-such-roll" }
  /** A certificate that verifies against the published root. */
  | {
      kind: "ok";
      /** Lowercase session id. */
      sessionId: string;
      /** Checksummed address of the test's creator. */
      authority: string;
      testName: string | null;
      /** Checksummed address of the student's wallet, as committed in the leaf. */
      candidate: string;
      name: string;
      rollNumber: number;
      score: number;
      questionCount: number;
      /** Unix seconds: when results were published. */
      issuedAt: number;
      /** The verified proof, for `verifyResultOnChain` or for export. */
      proof: ResultProof;
    };

/**
 * Looks up and verifies one student's certificate.
 *
 * `range` bounds the log search and is only consulted when the tree is
 * not already cached; pass `() => resultLogRange(session)` or `LOG_RANGE`
 * from chain.ts. `loadTree` exists so tests can supply a tree directly.
 *
 * Throws only for a certificate that *should* exist and cannot be
 * verified (an RPC that returned inconsistent leaves) -- never for the
 * ordinary "nothing here" cases, which are distinct `kind`s so the UI can
 * say something specific.
 */
export async function lookupCertificate(
  exam: DecExam,
  sessionId: string,
  rollNumber: number,
  range: LogRangeSource,
  loadTree: (root: Uint8Array, resultsCount: number) => Promise<ResultTree> = (root, count) =>
    loadPublishedTree(exam, sessionId, root, count, range)
): Promise<CertificateLookup> {
  const session = toSessionAccount(await exam.getSession(sessionId));
  if (!session) return { kind: "unavailable" };

  if (session.resultsPublishedAt === 0) return { kind: "not-published" };

  const root = session.resultsRoot;
  const tree = await loadTree(root, session.resultsCount);
  const proof = proofForRoll(tree, rollNumber);
  if (!proof) return { kind: "no-such-roll" };

  // `loadPublishedTree` already refused a tree that does not rebuild the
  // root. This re-checks the single proof that is about to be shown, so
  // the claim "this verifies" is literally true of the thing displayed,
  // and stays true if `loadTree` is ever swapped for a cached source.
  if (!verifyResultProof(proof, root)) {
    throw new Error("the recovered result does not verify against the published root");
  }

  const name = session.name.trim();
  return {
    kind: "ok",
    sessionId: session.sessionId,
    authority: session.authority,
    testName: name || null,
    candidate: proof.leaf.candidateAddress,
    name: proof.leaf.name,
    rollNumber: proof.leaf.rollNumber,
    score: proof.leaf.score,
    questionCount: proof.leaf.questionCount,
    issuedAt: session.resultsPublishedAt,
    proof,
  };
}
