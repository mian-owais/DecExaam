import { PublicKey, type Connection } from "@solana/web3.js";
import { decodeSession, isLegacySession } from "./accountDecode";
import { proofForRoll, verifyResultProof, type ResultTree } from "./resultLeaves";
import { loadPublishedTree } from "./v2Results";

/**
 * Looks up a student's certificate -- which is not an account at all.
 *
 * There is deliberately no per-student `Certificate` PDA: it would be rent
 * nothing can ever close. A certificate is a **proof**,
 * a leaf plus its siblings checked against the root the session published.
 * That is what removes the ~0.11 SOL per hundred students of permanently
 * unrecoverable rent, and what lets a result stay provable after the
 * submissions are closed (see merkle.rs and resultLeaves.ts).
 *
 * So "does this student have a certificate" becomes "is this student in the
 * verified results tree", and the data a certificate displays -- score,
 * question count, candidate -- comes from the proven leaf rather than from
 * an account. `issuedAt` is when the root was published, the only
 * wall-clock moment a v2 session records for its results.
 *
 * Node-safe, like the rest of the v2 read path, so the same lookup is
 * exercised by tests and by scripts/verifyResultLeaves.ts against a real
 * session rather than only through a page.
 */

export type V2CertificateLookup =
  /**
   * The session can't be read: it is gone, or it was created with an
   * earlier version of DecExam that this app no longer opens (`legacy`).
   * Nothing can be proven either way.
   */
  | { kind: "unavailable"; legacy: boolean }
  /** A session whose results have not been published, so nothing can be certified yet. */
  | { kind: "not-published" }
  /** Published, but no student with this roll number is in the tree. */
  | { kind: "no-such-roll" }
  | {
      kind: "ok";
      sessionPda: PublicKey;
      authority: PublicKey;
      testName: string | null;
      candidate: PublicKey;
      name: string;
      rollNumber: number;
      score: number;
      questionCount: number;
      /** Unix seconds the results root was published. */
      issuedAt: number;
    };

export async function lookupV2Certificate(
  connection: Connection,
  programId: PublicKey,
  sessionPda: PublicKey,
  rollNumber: number,
  /** Injectable so a page can share its cached loader and tests can supply a tree. */
  loadTree: (
    root: Uint8Array,
    resultsCount: number
  ) => Promise<ResultTree> = (root, count) => loadPublishedTree(connection, programId, sessionPda, root, count)
): Promise<V2CertificateLookup> {
  const info = await connection.getAccountInfo(sessionPda);
  const session = info ? decodeSession(info.data) : null;

  // Reported as unavailable, never as "no such certificate": an unreadable
  // session says nothing about whether the student has a result.
  if (!session) return { kind: "unavailable", legacy: info ? isLegacySession(info.data) : false };

  const publishedAt = (session.resultsPublishedAt as { toNumber(): number }).toNumber();
  if (publishedAt === 0) return { kind: "not-published" };

  const root = new Uint8Array(session.resultsRoot as number[]);
  const tree = await loadTree(root, session.resultsCount as number);

  const proof = proofForRoll(tree, rollNumber);
  if (!proof) return { kind: "no-such-roll" };

  // The tree was already checked against the root as a whole, so this is
  // not where tampering is caught. It is here because "a certificate" is
  // exactly "a leaf that verifies", and a lookup that returned `ok` without
  // actually verifying one would be vouching for something it never checked.
  if (!verifyResultProof(proof, root)) {
    throw new Error("the recovered result does not verify against the published root");
  }

  const name = typeof session.name === "string" ? session.name.trim() : "";
  return {
    kind: "ok",
    sessionPda,
    authority: session.authority as PublicKey,
    testName: name || null,
    candidate: new PublicKey(proof.leaf.candidate),
    name: proof.leaf.name,
    rollNumber: proof.leaf.rollNumber,
    score: proof.leaf.score,
    questionCount: proof.leaf.questionCount,
    issuedAt: publishedAt,
  };
}
