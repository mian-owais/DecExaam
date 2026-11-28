/**
 * A small published session, for the result and certificate tests.
 *
 * Three students: one who answered everything, one who answered some,
 * and a no-show. The leaves are built the way production builds them --
 * each one is encoded as a real `ResultLeafAppended` log with the
 * contract's ABI and decoded back through `fetchResultLeafEvents` -- so
 * the tests exercise the same decoding path a browser does, not a
 * hand-assembled shortcut around it. The root is whatever those leaves
 * hash to, which is what the contract would have published.
 *
 * `fakeExam` stands in for the TypeChain contract handle. It answers the
 * handful of members the result code touches and counts log queries, so
 * a test can assert that something did (or did not) reach the network.
 *
 * Test support only. Not imported by the app.
 */

import { Wallet, type Log } from "ethers";
import type { DecExam, IDecExam } from "./evm/generated/typechain";
import { DecExam__factory } from "./evm/generated/typechain";
import { fetchResultLeafEvents, type LeafEvent } from "./resultLeaves";
import { leafHash, publishedRootFromLeaves } from "./merkleResults";

export const SESSION_ID = `0x${"5e".repeat(32)}`;
export const AUTHORITY = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
export const PUBLISHED_AT = 1_800_000_000;
export const START_TIME = 1_799_990_000;
export const TEST_NAME = "EVM fixture";

/** Deterministic student wallets: fixed keys, so addresses never change between runs. */
const studentAddress = (n: number) => new Wallet(`0x${n.toString(16).padStart(64, "0")}`).address;

const STUDENTS = [
  { rollNumber: 1, name: "Student 1", score: 3, attempted: true, timeTaken: 174, answers: [0, 1, 2], timestamps: [174, 174, 174] },
  { rollNumber: 2, name: "Student 2", score: 1, attempted: true, timeTaken: 240, answers: [0, 0, 0xff], timestamps: [240, 240, 0] },
  { rollNumber: 3, name: "Student 3", score: 0, attempted: false, timeTaken: 0, answers: [0xff, 0xff, 0xff], timestamps: [0, 0, 0] },
];

const iface = DecExam__factory.createInterface();
const leafEvent = iface.getEvent("ResultLeafAppended");

/** The three leaves as the contract would have logged them, in append order. */
export function encodedLeafLogs(): { topics: string[]; data: string }[] {
  return STUDENTS.map((s, leafIndex) =>
    iface.encodeEventLog(leafEvent, [
      SESSION_ID,
      leafIndex,
      s.rollNumber,
      studentAddress(s.rollNumber),
      s.name,
      s.score,
      3,
      s.attempted,
      s.timeTaken,
      new Uint8Array(s.answers),
      s.timestamps,
    ])
  );
}

export type FakeExamOptions = {
  /** Make every log query reject with this error. */
  failWith?: Error;
  /** Overrides for the session `getSession` returns; `null` for a session that does not exist. */
  session?: Partial<IDecExam.SessionViewStructOutput> | null;
  /** Resolve log queries after this many milliseconds, to let concurrent callers overlap. */
  delayMs?: number;
};

export type FakeExam = { exam: DecExam; logQueries: () => number };

/** A stand-in contract handle that serves the fixture's logs and session. */
export function fakeExam(root: Uint8Array, opts: FakeExamOptions = {}): FakeExam {
  let logQueries = 0;
  const logs = encodedLeafLogs();
  const rootHex = `0x${Buffer.from(root).toString("hex")}`;
  const zero = `0x${"00".repeat(32)}`;

  const baseSession = {
    exists: true,
    closed: false,
    sessionId: SESSION_ID,
    testId: 1n,
    authority: AUTHORITY,
    name: TEST_NAME,
    signers: [AUTHORITY],
    threshold: 1n,
    approvalBitmap: 1n,
    revealThreshold: 1n,
    revealApprovalBitmap: 1n,
    startTime: BigInt(START_TIME),
    isUnlocked: true,
    questionCount: 3n,
    durationSeconds: 600n,
    questionsContentHash: zero,
    questionsUri: "store://fixture",
    contentKeyCommitment: zero,
    questionsDecryptionKey: zero,
    contentKeyRevealed: true,
    answerKeyCommitment: zero,
    revealedAnswerKey: "0x000102",
    keyRevealed: true,
    salt: zero,
    status: 3n,
    disputeWindowSeconds: 86_400n,
    submissionsCount: 3n,
    resultsCount: 3n,
    resultsRoot: rootHex,
    resultsPublishedAt: BigInt(PUBLISHED_AT),
  };
  const session =
    opts.session === null
      ? { ...baseSession, exists: false, authority: "0x0000000000000000000000000000000000000000" }
      : { ...baseSession, ...opts.session };

  const exam = {
    runner: { provider: { getBlockNumber: async () => 100 } },
    filters: { ResultLeafAppended: (sessionId: string) => ({ sessionId }) },
    queryFilter: async () => {
      logQueries++;
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      if (opts.failWith) throw opts.failWith;
      return logs.map((log) => ({ args: iface.decodeEventLog(leafEvent, log.data, log.topics) }) as unknown as Log);
    },
    getSession: async () => session,
    getRoster: async () => [],
    rosterCount: async () => 0n,
  } as unknown as DecExam;

  return { exam, logQueries: () => logQueries };
}

/** A handle that fails the test if anything at all is asked of it. */
export const networkForbidden = new Proxy({} as DecExam, {
  get: () => {
    throw new Error("NETWORK_TOUCHED");
  },
});

/** The block range every fixture query uses: one window covers it. */
export const RANGE = { fromBlock: 1, maxLogRange: 100_000 };

/** The fixture's leaves, decoded from their logs, and the root they publish. */
export async function fixtureLeaves(): Promise<{ leaves: LeafEvent[]; root: Uint8Array }> {
  const leaves = await fetchResultLeafEvents(fakeExam(new Uint8Array(32)).exam, SESSION_ID, RANGE);
  return { leaves, root: publishedRootFromLeaves(leaves.map(leafHash)) };
}

export { studentAddress };
