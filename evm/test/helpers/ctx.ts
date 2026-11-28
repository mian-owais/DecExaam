import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { DecExam } from "../../typechain-types";
import { answerKeyCommitment, filled, hex0x, sampleKey, sha256 } from "./reference";

/**
 * The shared harness: the EVM counterpart of
 * `programs/decexam/tests/common/mod.rs`. A deployed contract, one
 * session, and a helper per instruction.
 */

export const MIN_DISPUTE_WINDOW_SECONDS = 24 * 60 * 60;
export const MAX_DISPUTE_WINDOW_SECONDS = 180 * 24 * 60 * 60;
export const MAX_STUDENT_FUND_WEI = ethers.parseEther("0.05");

export const Status = { Created: 0n, Unlocked: 1n, Ended: 2n, Completed: 3n } as const;

export type SessionOptions = {
  numSigners?: number;
  threshold?: number;
  revealThreshold?: number;
  questionCount?: number;
  durationSeconds?: number;
  startOffset?: number;
  disputeWindowSeconds?: number;
  answerKey?: Uint8Array;
  testId?: bigint;
  name?: string;
  uri?: string;
};

export async function deployDecExam() {
  const exam = (await ethers.deployContract("DecExam", [MAX_STUDENT_FUND_WEI])) as unknown as DecExam;
  await exam.waitForDeployment();
  return exam;
}

/**
 * Wallet layout: [0] authority, [1..5] signers, [6] outsider/cranker,
 * [7..] candidates.
 */
export async function wallets() {
  const all = await ethers.getSigners();
  return { authority: all[0], signers: all.slice(1, 6), outsider: all[6], candidates: all.slice(7) };
}

export class Ctx {
  nextCandidate = 0;

  constructor(
    readonly exam: DecExam,
    readonly authority: HardhatEthersSigner,
    readonly signers: HardhatEthersSigner[],
    readonly outsider: HardhatEthersSigner,
    readonly pool: HardhatEthersSigner[],
    readonly sessionId: string,
    readonly questionCount: number,
    readonly durationSeconds: number,
    readonly threshold: number,
    readonly revealThreshold: number,
    readonly answerKey: Uint8Array,
    readonly salt: Uint8Array,
    readonly contentKey: Uint8Array
  ) {}

  session() {
    return this.exam.getSession(this.sessionId);
  }

  newCandidate(): HardhatEthersSigner {
    const c = this.pool[this.nextCandidate];
    if (!c) throw new Error("candidate pool exhausted");
    this.nextCandidate += 1;
    return c;
  }

  register(candidate: string, roll: number, name: string, fund: bigint = 0n) {
    return this.exam.connect(this.authority).registerStudent(this.sessionId, candidate, roll, name, { value: fund });
  }

  removeStudent(roll: number) {
    return this.exam.connect(this.authority).removeStudent(this.sessionId, roll);
  }

  approve(idx: number) {
    return this.exam.connect(this.signers[idx]).approveUnlock(this.sessionId);
  }

  approveReveal(idx: number) {
    return this.exam.connect(this.signers[idx]).approveReveal(this.sessionId);
  }

  /** Collects exactly `revealThreshold` reveal approvals, skipping any already recorded. */
  async ensureRevealApproved() {
    for (let idx = 0; idx < this.revealThreshold; idx += 1) {
      const bitmap = (await this.session()).revealApprovalBitmap;
      if ((bitmap & (1n << BigInt(idx))) === 0n) await this.approveReveal(idx);
    }
  }

  unlock() {
    return this.exam.connect(this.outsider).unlockSession(this.sessionId);
  }

  revealContentKey() {
    return this.exam.connect(this.authority).revealContentKey(this.sessionId, hex0x(this.contentKey));
  }

  answer(candidate: HardhatEthersSigner, entries: [number, number][]) {
    return this.exam.connect(candidate).submitAnswers(
      this.sessionId,
      entries.map(([questionIndex, answer]) => ({ questionIndex, answer }))
    );
  }

  submitTest(candidate: HardhatEthersSigner) {
    return this.exam.connect(candidate).submitTest(this.sessionId);
  }

  endTest() {
    return this.exam.connect(this.outsider).endTest(this.sessionId);
  }

  async revealKey() {
    return this.revealKeyChunk(0, this.answerKey);
  }

  async revealKeyChunk(startIndex: number, chunk: Uint8Array) {
    await this.ensureRevealApproved();
    return this.revealKeyChunkUnapproved(startIndex, chunk);
  }

  revealKeyChunkUnapproved(startIndex: number, chunk: Uint8Array) {
    return this.exam
      .connect(this.authority)
      .revealAnswerKey(this.sessionId, startIndex, hex0x(chunk), hex0x(this.salt));
  }

  openResults() {
    return this.exam.connect(this.authority).openResults(this.sessionId);
  }

  score(candidate: string) {
    return this.exam.connect(this.outsider).scoreSubmission(this.sessionId, candidate);
  }

  publishResults() {
    return this.exam.connect(this.outsider).publishResults(this.sessionId);
  }

  closeCandidate(roll: number, cranker: HardhatEthersSigner = this.outsider) {
    return this.exam.connect(cranker).closeCandidate(this.sessionId, roll);
  }

  closeSession() {
    return this.exam.connect(this.authority).closeSession(this.sessionId);
  }

  extendDisputeWindow(seconds: number) {
    return this.exam.connect(this.authority).extendDisputeWindow(this.sessionId, seconds);
  }

  candidateOf(address: string) {
    return this.exam.getCandidate(this.sessionId, address);
  }

  warp(seconds: number) {
    return time.increase(seconds);
  }

  /** Approve, unlock, wait out the window, end. */
  async runToEnded() {
    for (let i = 0; i < this.threshold; i += 1) await this.approve(i);
    await this.unlock();
    await this.warp(this.durationSeconds + 1);
    await this.endTest();
  }
}

export function sessionParams(signers: string[], startTime: number, o: SessionOptions, commitments: {
  contentKeyCommitment: string;
  answerKeyCommitment: string;
}) {
  const threshold = o.threshold ?? 1;
  return {
    testId: o.testId ?? 1n,
    name: o.name ?? "mock v2 session",
    signers,
    threshold,
    revealThreshold: o.revealThreshold ?? threshold,
    startTime,
    questionCount: o.questionCount ?? 5,
    durationSeconds: o.durationSeconds ?? 3600,
    disputeWindowSeconds: o.disputeWindowSeconds ?? MIN_DISPUTE_WINDOW_SECONDS,
    questionsContentHash: hex0x(filled(1)),
    questionsUri: o.uri ?? "mock://questions",
    contentKeyCommitment: commitments.contentKeyCommitment,
    answerKeyCommitment: commitments.answerKeyCommitment,
  };
}

/** A fresh contract with one session, the counterpart of `new_session_with`. */
export async function newSession(o: SessionOptions = {}, existing?: DecExam): Promise<Ctx> {
  const exam = existing ?? (await deployDecExam());
  const w = await wallets();
  const numSigners = o.numSigners ?? 1;
  const questionCount = o.questionCount ?? 5;
  const answerKey = o.answerKey ?? sampleKey(questionCount);
  const salt = filled(7);
  const contentKey = filled(5);
  const signers = w.signers.slice(0, numSigners);
  const startTime = (await time.latest()) + (o.startOffset ?? 0);

  const params = sessionParams(
    signers.map((s) => s.address),
    startTime,
    { ...o, questionCount },
    {
      contentKeyCommitment: hex0x(sha256(contentKey)),
      answerKeyCommitment: hex0x(answerKeyCommitment(answerKey, salt)),
    }
  );
  await exam.connect(w.authority).initializeTestSession(params);
  const sessionId = await exam.sessionIdOf(w.authority.address, params.testId);

  return new Ctx(
    exam,
    w.authority,
    signers,
    w.outsider,
    w.candidates,
    sessionId,
    questionCount,
    params.durationSeconds,
    params.threshold,
    params.revealThreshold,
    answerKey,
    salt,
    contentKey
  );
}

/** Attempts an init with the given signer set and thresholds, returning the unsent call. */
export async function tryNewSession(signers: string[], threshold: number, revealThreshold: number, questionCount = 4) {
  const exam = await deployDecExam();
  const w = await wallets();
  const params = sessionParams(signers, await time.latest(), { threshold, revealThreshold, questionCount }, {
    contentKeyCommitment: hex0x(filled(4)),
    answerKeyCommitment: hex0x(filled(2)),
  });
  return { exam, call: exam.connect(w.authority).initializeTestSession(params) };
}
