import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { Status, deployDecExam, newSession, sessionParams, tryNewSession, wallets } from "./helpers/ctx";
import * as ref from "./helpers/reference";

/** Ports of reveal_threshold.rs and answer_key_commitment.rs. */
describe("DecExam reveal gate (reveal_threshold.rs)", () => {
  it("reveal is refused below the threshold and accepted at it", async () => {
    const ctx = await newSession({ numSigners: 3, threshold: 1, revealThreshold: 2, questionCount: 4 });
    await ctx.runToEnded();

    await expect(ctx.revealKeyChunkUnapproved(0, ctx.answerKey)).to.be.revertedWithCustomError(
      ctx.exam,
      "RevealApprovalsNotMet"
    );
    await ctx.approveReveal(0);
    await expect(ctx.revealKeyChunkUnapproved(0, ctx.answerKey)).to.be.revertedWithCustomError(
      ctx.exam,
      "RevealApprovalsNotMet"
    );
    await ctx.approveReveal(2);
    expect((await ctx.session()).revealApprovalBitmap).to.equal(0b101n);
    await ctx.revealKeyChunkUnapproved(0, ctx.answerKey);
    expect((await ctx.session()).status).to.equal(Status.Completed);
  });

  it("unlock approvals do not count toward the reveal", async () => {
    const ctx = await newSession({ numSigners: 2, threshold: 2, revealThreshold: 1, questionCount: 4 });
    await ctx.runToEnded();
    expect((await ctx.session()).approvalBitmap).to.equal(0b11n);
    expect((await ctx.session()).revealApprovalBitmap).to.equal(0n);
    await expect(ctx.revealKeyChunkUnapproved(0, ctx.answerKey)).to.be.revertedWithCustomError(
      ctx.exam,
      "RevealApprovalsNotMet"
    );
  });

  it("approve_reveal rejects outsiders and double approval", async () => {
    const ctx = await newSession({ numSigners: 2, threshold: 1, revealThreshold: 2, questionCount: 4 });
    await ctx.runToEnded();
    await expect(ctx.exam.connect(ctx.outsider).approveReveal(ctx.sessionId)).to.be.revertedWithCustomError(
      ctx.exam,
      "UnauthorizedSigner"
    );
    await ctx.approveReveal(0);
    await expect(ctx.approveReveal(0)).to.be.revertedWithCustomError(ctx.exam, "AlreadyApproved");
  });

  it("approve_reveal rejects before the exam has ended", async () => {
    const ctx = await newSession({ numSigners: 1, questionCount: 4 });
    await expect(ctx.approveReveal(0)).to.be.revertedWithCustomError(ctx.exam, "TestNotEnded");
    await ctx.approve(0);
    await ctx.unlock();
    await expect(ctx.approveReveal(0)).to.be.revertedWithCustomError(ctx.exam, "TestNotEnded");
    await expect(ctx.revealKeyChunkUnapproved(0, ctx.answerKey)).to.be.revertedWithCustomError(
      ctx.exam,
      "TestNotEnded"
    );
  });

  it("a multi-chunk reveal is gated on every chunk and must be contiguous", async () => {
    const ctx = await newSession({ numSigners: 1, questionCount: 6 });
    await ctx.runToEnded();
    await expect(ctx.revealKeyChunkUnapproved(0, ctx.answerKey.slice(0, 3))).to.be.revertedWithCustomError(
      ctx.exam,
      "RevealApprovalsNotMet"
    );
    await ctx.revealKeyChunk(0, ctx.answerKey.slice(0, 3));
    await expect(ctx.revealKeyChunk(2, ctx.answerKey.slice(3))).to.be.revertedWithCustomError(ctx.exam, "InvalidChunk");
    await expect(ctx.revealKeyChunk(3, new Uint8Array(4))).to.be.revertedWithCustomError(
      ctx.exam,
      "TooManyAnswerKeyEntries"
    );
    await ctx.revealKeyChunk(3, ctx.answerKey.slice(3));
    // Completed: no further chunks.
    await expect(ctx.revealKeyChunk(6, new Uint8Array(0))).to.be.revertedWithCustomError(ctx.exam, "TestNotEnded");
  });

  it("a key byte of 0xFF is refused", async () => {
    const ctx = await newSession({ questionCount: 3 });
    await ctx.runToEnded();
    await expect(ctx.revealKeyChunk(0, new Uint8Array([0, 0xff, 1]))).to.be.revertedWithCustomError(
      ctx.exam,
      "ReservedAnswerByte"
    );
  });

  it("a key or salt that does not match the commitment is refused, and can be retried", async () => {
    const ctx = await newSession({ questionCount: 4 });
    await ctx.runToEnded();
    await expect(ctx.revealKeyChunk(0, new Uint8Array([0, 1, 2, 2]))).to.be.revertedWithCustomError(
      ctx.exam,
      "AnswerKeyMismatch"
    );
    await expect(
      ctx.exam
        .connect(ctx.authority)
        .revealAnswerKey(ctx.sessionId, 0, ref.hex0x(ctx.answerKey), ref.hex0x(ref.filled(8)))
    ).to.be.revertedWithCustomError(ctx.exam, "AnswerKeyMismatch");
    expect((await ctx.session()).revealedAnswerKey).to.equal("0x");
    await ctx.revealKey();
  });

  it("initialize rejects an unreachable or zero reveal threshold", async () => {
    const w = await wallets();
    const two = [w.signers[0].address, w.signers[1].address];
    let attempt = await tryNewSession(two, 1, 3);
    await expect(attempt.call).to.be.revertedWithCustomError(attempt.exam, "InvalidThreshold");
    attempt = await tryNewSession(two, 1, 0);
    await expect(attempt.call).to.be.revertedWithCustomError(attempt.exam, "InvalidThreshold");
  });

  it("initialize rejects duplicate signers, adjacent or not, and accepts a distinct set", async () => {
    const w = await wallets();
    const [a, b, c] = w.signers.map((s) => s.address);
    let attempt = await tryNewSession([a, b, a], 1, 1);
    await expect(attempt.call).to.be.revertedWithCustomError(attempt.exam, "DuplicateSigner");
    attempt = await tryNewSession([a, a, b], 1, 1);
    await expect(attempt.call).to.be.revertedWithCustomError(attempt.exam, "DuplicateSigner");
    attempt = await tryNewSession([a, b, c], 2, 3);
    await attempt.call;
  });
});

describe("DecExam answer-key commitment (answer_key_commitment.rs)", () => {
  const SALT_7 = ref.filled(7);
  const saltB = Uint8Array.from({ length: 32 }, (_, i) => i);

  it("the reference matches the cross-language vectors", () => {
    const v = ref.COMMITMENT_VECTORS;
    expect(ref.hex(ref.answerKeyCommitment(new Uint8Array(), SALT_7))).to.equal(v.empty);
    expect(ref.hex(ref.answerKeyCommitment(new Uint8Array([0, 1]), SALT_7))).to.equal(v.two);
    expect(ref.hex(ref.answerKeyCommitment(ref.sampleKey(4), SALT_7))).to.equal(v.four);
    expect(ref.hex(ref.answerKeyCommitment(ref.sampleKey(120), SALT_7))).to.equal(v.max);
    expect(ref.hex(ref.answerKeyCommitment(new Uint8Array([0xfe]), SALT_7))).to.equal(v.highestByte);
    expect(ref.hex(ref.answerKeyCommitment(new Uint8Array([0, 1]), saltB))).to.equal(v.twoSaltB);
  });

  /**
   * The real check: a session created with the pinned commitment (bytes
   * neither this suite nor the contract produced) must accept the reveal.
   */
  const onChain: [string, Uint8Array, Uint8Array, string][] = [
    ["2 questions", new Uint8Array([0, 1]), SALT_7, ref.COMMITMENT_VECTORS.two],
    ["4 questions", ref.sampleKey(4), SALT_7, ref.COMMITMENT_VECTORS.four],
    ["MAX_QUESTIONS", ref.sampleKey(120), SALT_7, ref.COMMITMENT_VECTORS.max],
    ["the highest permitted answer byte", new Uint8Array([0xfe]), SALT_7, ref.COMMITMENT_VECTORS.highestByte],
    ["a different salt", new Uint8Array([0, 1]), saltB, ref.COMMITMENT_VECTORS.twoSaltB],
  ];
  for (const [what, key, salt, commitment] of onChain) {
    it(`the contract accepts the pinned commitment for ${what}`, async () => {
      const exam = await deployDecExam();
      const w = await wallets();
      const params = sessionParams([w.signers[0].address], await time.latest(), { questionCount: key.length, durationSeconds: 10 }, {
        contentKeyCommitment: ref.hex0x(ref.filled(4)),
        answerKeyCommitment: `0x${commitment}`,
      });
      await exam.connect(w.authority).initializeTestSession(params);
      const id = await exam.sessionIdOf(w.authority.address, params.testId);
      await exam.connect(w.signers[0]).approveUnlock(id);
      await exam.unlockSession(id);
      await time.increase(11);
      await exam.endTest(id);
      await exam.connect(w.signers[0]).approveReveal(id);
      await exam.connect(w.authority).revealAnswerKey(id, 0, ref.hex0x(key), ref.hex0x(salt));
      expect((await exam.getSession(id)).keyRevealed).to.equal(true);
    });
  }

  it("a shorter key padded with salt bytes does not collide", async () => {
    const a = ref.answerKeyCommitment(new Uint8Array([1, 2, 3]), ref.filled(9));
    const saltShift = ref.filled(9);
    saltShift[0] = 3;
    const b = ref.answerKeyCommitment(new Uint8Array([1, 2]), saltShift);
    expect(ref.hex(a)).to.equal("bbd03172f6ac7ca3c059bcf7c7c8340cfcb7b2aa39ebab09e9b419f7ef7ecfdc");
    expect(ref.hex(b)).to.equal("ab33d3dc4b1ccbc5ee7e4ee665332b31725123691f5e0ddcc5bdec09cd0b3e16");
    expect(ethers.hexlify(a)).to.not.equal(ethers.hexlify(b));
  });
});
