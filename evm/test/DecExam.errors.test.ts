import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import {
  MAX_DISPUTE_WINDOW_SECONDS,
  MAX_STUDENT_FUND_WEI,
  MIN_DISPUTE_WINDOW_SECONDS,
  deployDecExam,
  newSession,
  sessionParams,
  wallets,
} from "./helpers/ctx";
import { filled, hex0x } from "./helpers/reference";

/** Ports of programs/decexam/tests/error_paths.rs, plus the init bounds. */
describe("DecExam error paths (error_paths.rs)", () => {
  it("registering twice at one roll number is rejected and changes nothing", async () => {
    const ctx = await newSession();
    const a = ctx.newCandidate();
    const b = ctx.newCandidate();
    await ctx.register(a.address, 1, "Alice");
    await expect(ctx.register(b.address, 1, "Bob")).to.be.revertedWithCustomError(ctx.exam, "RollNumberTaken");
    expect((await ctx.session()).submissionsCount).to.equal(1n);
    expect((await ctx.exam.getCandidateByRoll(ctx.sessionId, 1)).name).to.equal("Alice");
  });

  it("one address cannot hold two roll numbers in a session", async () => {
    const ctx = await newSession();
    const a = ctx.newCandidate();
    await ctx.register(a.address, 1, "Alice");
    await expect(ctx.register(a.address, 2, "Alice")).to.be.revertedWithCustomError(
      ctx.exam,
      "CandidateAlreadyRegistered"
    );
  });

  it("registration is closed once the test has ended", async () => {
    const ctx = await newSession();
    await ctx.runToEnded();
    await expect(ctx.register(ctx.newCandidate().address, 1, "Late")).to.be.revertedWithCustomError(
      ctx.exam,
      "RegistrationClosed"
    );
  });

  it("registration stays open while the exam is unlocked, but removal does not", async () => {
    const ctx = await newSession();
    await ctx.approve(0);
    await ctx.unlock();
    const late = ctx.newCandidate();
    await ctx.register(late.address, 9, "Latecomer");
    await expect(ctx.removeStudent(9)).to.be.revertedWithCustomError(ctx.exam, "RegistrationClosed");
  });

  it("funding above the cap is rejected", async () => {
    const ctx = await newSession();
    await expect(
      ctx.register(ctx.newCandidate().address, 1, "Alice", MAX_STUDENT_FUND_WEI + 1n)
    ).to.be.revertedWithCustomError(ctx.exam, "FundingTooLarge");
    await ctx.register(ctx.newCandidate().address, 1, "Alice", MAX_STUDENT_FUND_WEI);
  });

  it("a student name over 64 bytes is rejected", async () => {
    const ctx = await newSession();
    await expect(ctx.register(ctx.newCandidate().address, 1, "x".repeat(65))).to.be.revertedWithCustomError(
      ctx.exam,
      "NameTooLong"
    );
    await ctx.register(ctx.newCandidate().address, 1, "x".repeat(64));
    // The bound is bytes, not characters, as in Rust.
    await expect(ctx.register(ctx.newCandidate().address, 2, "é".repeat(33))).to.be.revertedWithCustomError(
      ctx.exam,
      "NameTooLong"
    );
  });

  it("only the authority registers, removes, reveals, opens and extends", async () => {
    const ctx = await newSession();
    const c = ctx.newCandidate();
    const stranger = ctx.exam.connect(ctx.outsider);
    await expect(stranger.registerStudent(ctx.sessionId, c.address, 1, "A")).to.be.revertedWithCustomError(
      ctx.exam,
      "UnauthorizedSigner"
    );
    await ctx.register(c.address, 1, "A");
    for (const call of [
      () => stranger.removeStudent(ctx.sessionId, 1),
      () => stranger.revealContentKey(ctx.sessionId, hex0x(ctx.contentKey)),
      () => stranger.revealAnswerKey(ctx.sessionId, 0, hex0x(ctx.answerKey), hex0x(ctx.salt)),
      () => stranger.openResults(ctx.sessionId),
      () => stranger.extendDisputeWindow(ctx.sessionId, MIN_DISPUTE_WINDOW_SECONDS + 1),
      () => stranger.closeSession(ctx.sessionId),
    ]) {
      await expect(call()).to.be.revertedWithCustomError(ctx.exam, "UnauthorizedSigner");
    }
  });

  it("a signer cannot approve the unlock twice, and an outsider not at all", async () => {
    const ctx = await newSession({ numSigners: 2, threshold: 2 });
    await ctx.approve(0);
    await expect(ctx.approve(0)).to.be.revertedWithCustomError(ctx.exam, "AlreadyApproved");
    await expect(ctx.exam.connect(ctx.outsider).approveUnlock(ctx.sessionId)).to.be.revertedWithCustomError(
      ctx.exam,
      "UnauthorizedSigner"
    );
    expect((await ctx.session()).approvalBitmap).to.equal(0b01n);
    await ctx.approve(1);
    expect((await ctx.session()).approvalBitmap).to.equal(0b11n);
  });

  it("unlock needs the signer threshold", async () => {
    const ctx = await newSession({ numSigners: 2, threshold: 2 });
    await ctx.approve(0);
    await expect(ctx.unlock()).to.be.revertedWithCustomError(ctx.exam, "UnlockConditionsNotMet");
  });

  it("unlock waits for the start time", async () => {
    const ctx = await newSession({ startOffset: 1000 });
    await ctx.approve(0);
    await expect(ctx.unlock()).to.be.revertedWithCustomError(ctx.exam, "UnlockConditionsNotMet");
    await ctx.warp(1000);
    await ctx.unlock();
  });

  it("a session cannot be unlocked twice, nor approved after unlock", async () => {
    const ctx = await newSession({ numSigners: 2, threshold: 1 });
    await ctx.approve(0);
    await ctx.unlock();
    await expect(ctx.unlock()).to.be.revertedWithCustomError(ctx.exam, "AlreadyUnlocked");
    await expect(ctx.approve(1)).to.be.revertedWithCustomError(ctx.exam, "AlreadyUnlocked");
  });

  it("answers are refused before unlock", async () => {
    const ctx = await newSession();
    const c = ctx.newCandidate();
    await ctx.register(c.address, 1, "Alice");
    await expect(ctx.answer(c, [[0, 0]])).to.be.revertedWithCustomError(ctx.exam, "SessionNotUnlocked");
    await expect(ctx.submitTest(c)).to.be.revertedWithCustomError(ctx.exam, "SessionNotUnlocked");
  });

  it("an unregistered wallet cannot answer or lock", async () => {
    const ctx = await newSession();
    await ctx.approve(0);
    await ctx.unlock();
    await expect(ctx.answer(ctx.outsider, [[0, 0]])).to.be.revertedWithCustomError(ctx.exam, "NotRegistered");
    await expect(ctx.submitTest(ctx.outsider)).to.be.revertedWithCustomError(ctx.exam, "NotRegistered");
  });

  it("an out-of-range question index is rejected and the batch leaves the paper untouched", async () => {
    const ctx = await newSession({ questionCount: 3 });
    const c = ctx.newCandidate();
    await ctx.register(c.address, 1, "Alice");
    await ctx.approve(0);
    await ctx.unlock();
    await expect(
      ctx.answer(c, [
        [0, 1],
        [3, 1],
      ])
    ).to.be.revertedWithCustomError(ctx.exam, "WrongQuestionIndex");
    expect((await ctx.candidateOf(c.address)).answers).to.equal("0xffffff");
    await expect(
      ctx.answer(c, [
        [0, 1],
        [0, 2],
        [1, 1],
        [2, 1],
      ])
    ).to.be.revertedWithCustomError(ctx.exam, "TooManyItems");
  });

  it("answers are accepted at the last second and refused after the window closes", async () => {
    const ctx = await newSession({ durationSeconds: 100 });
    const c = ctx.newCandidate();
    await ctx.register(c.address, 1, "Alice");
    await ctx.approve(0);
    await ctx.unlock();
    const s = await ctx.session();
    const windowEnd = Number(s.startTime + s.durationSeconds);

    // Exactly at the boundary: answers land, the test cannot end.
    await time.setNextBlockTimestamp(windowEnd);
    await ctx.answer(c, [[0, 0]]);
    expect(Number((await ctx.candidateOf(c.address)).timestamps[0])).to.equal(100);

    await time.setNextBlockTimestamp(windowEnd + 1);
    await expect(ctx.answer(c, [[1, 1]])).to.be.revertedWithCustomError(ctx.exam, "ExamWindowClosed");
    // Locking has no time check: allowed until someone ends the test.
    await ctx.submitTest(c);
    await ctx.endTest();
    await expect(ctx.answer(c, [[1, 1]])).to.be.revertedWithCustomError(ctx.exam, "SessionNotUnlocked");
  });

  it("answers are refused after the submission locks", async () => {
    const ctx = await newSession();
    const c = ctx.newCandidate();
    await ctx.register(c.address, 1, "Alice");
    await ctx.approve(0);
    await ctx.unlock();
    await ctx.submitTest(c);
    await expect(ctx.answer(c, [[0, 0]])).to.be.revertedWithCustomError(ctx.exam, "SubmissionLocked");
  });

  it("a submission cannot be locked twice", async () => {
    const ctx = await newSession();
    const c = ctx.newCandidate();
    await ctx.register(c.address, 1, "Alice");
    await ctx.approve(0);
    await ctx.unlock();
    await ctx.submitTest(c);
    await expect(ctx.submitTest(c)).to.be.revertedWithCustomError(ctx.exam, "AlreadyLocked");
  });

  it("the test cannot end while the window is open, or before unlock", async () => {
    const ctx = await newSession({ durationSeconds: 100 });
    await expect(ctx.endTest()).to.be.revertedWithCustomError(ctx.exam, "SessionNotUnlocked");
    await ctx.approve(0);
    await ctx.unlock();
    const s = await ctx.session();
    await time.setNextBlockTimestamp(Number(s.startTime + s.durationSeconds));
    await expect(ctx.endTest()).to.be.revertedWithCustomError(ctx.exam, "ExamWindowStillOpen");
    await ctx.endTest();
  });

  it("the content key needs an unlocked session, the right key, and reveals once", async () => {
    const ctx = await newSession();
    await expect(ctx.revealContentKey()).to.be.revertedWithCustomError(ctx.exam, "ContentKeyNotUnlocked");
    await ctx.approve(0);
    await ctx.unlock();
    await expect(
      ctx.exam.connect(ctx.authority).revealContentKey(ctx.sessionId, hex0x(filled(6)))
    ).to.be.revertedWithCustomError(ctx.exam, "ContentKeyMismatch");
    await ctx.revealContentKey();
    await expect(ctx.revealContentKey()).to.be.revertedWithCustomError(ctx.exam, "ContentKeyAlreadyRevealed");
  });

  it("unknown sessions are reported as such", async () => {
    const ctx = await newSession();
    const missing = hex0x(filled(0xab));
    await expect(ctx.exam.unlockSession(missing)).to.be.revertedWithCustomError(ctx.exam, "SessionNotFound");
    await expect(ctx.exam.endTest(missing)).to.be.revertedWithCustomError(ctx.exam, "SessionNotFound");
    expect((await ctx.exam.getSession(missing)).exists).to.equal(false);
  });

  describe("initialize_test_session bounds", () => {
    async function init(overrides: Record<string, unknown>) {
      const exam = await deployDecExam();
      const w = await wallets();
      const base = sessionParams([w.signers[0].address], await time.latest(), { questionCount: 4 }, {
        contentKeyCommitment: hex0x(filled(4)),
        answerKeyCommitment: hex0x(filled(2)),
      });
      return { exam, call: exam.connect(w.authority).initializeTestSession({ ...base, ...overrides }) };
    }

    const cases: [string, Record<string, unknown>, string][] = [
      ["a session name over 80 bytes", { name: "n".repeat(81) }, "SessionNameTooLong"],
      ["zero questions", { questionCount: 0 }, "InvalidQuestionCount"],
      ["more than 120 questions", { questionCount: 121 }, "TooManyItems"],
      ["a URI over 200 bytes", { questionsUri: "u".repeat(201) }, "TooManyItems"],
      ["a zero duration", { durationSeconds: 0 }, "InvalidDuration"],
      ["a duration past u16 seconds", { durationSeconds: 65536 }, "InvalidDuration"],
      ["a dispute window under a day", { disputeWindowSeconds: MIN_DISPUTE_WINDOW_SECONDS - 1 }, "InvalidDisputeWindow"],
      ["a dispute window over 180 days", { disputeWindowSeconds: MAX_DISPUTE_WINDOW_SECONDS + 1 }, "InvalidDisputeWindow"],
      ["a zero unlock threshold", { threshold: 0 }, "InvalidThreshold"],
      ["an unlock threshold above the signer count", { threshold: 2 }, "InvalidThreshold"],
      ["an empty signer set", { signers: [] }, "InvalidThreshold"],
    ];
    for (const [what, overrides, error] of cases) {
      it(`rejects ${what}`, async () => {
        const { exam, call } = await init(overrides);
        await expect(call).to.be.revertedWithCustomError(exam, error);
      });
    }

    it("rejects more than five signers", async () => {
      const six = Array.from({ length: 6 }, () => ethers.Wallet.createRandom().address);
      const { exam, call } = await init({ signers: six });
      await expect(call).to.be.revertedWithCustomError(exam, "TooManyItems");
    });

    it("accepts the extremes", async () => {
      const five = Array.from({ length: 5 }, () => ethers.Wallet.createRandom().address);
      const { call } = await init({
        name: "n".repeat(80),
        questionsUri: "u".repeat(200),
        questionCount: 120,
        durationSeconds: 65535,
        disputeWindowSeconds: MAX_DISPUTE_WINDOW_SECONDS,
        signers: five,
        threshold: 5,
        revealThreshold: 5,
      });
      await call;
    });

    it("rejects a second session at the same (authority, testId)", async () => {
      const ctx = await newSession();
      const params = sessionParams([ctx.signers[0].address], await time.latest(), {}, {
        contentKeyCommitment: hex0x(filled(4)),
        answerKeyCommitment: hex0x(filled(2)),
      });
      await expect(ctx.exam.connect(ctx.authority).initializeTestSession(params)).to.be.revertedWithCustomError(
        ctx.exam,
        "SessionAlreadyExists"
      );
      // A different authority may use the same testId: the id is per creator.
      await ctx.exam.connect(ctx.outsider).initializeTestSession(params);
    });
  });
});
