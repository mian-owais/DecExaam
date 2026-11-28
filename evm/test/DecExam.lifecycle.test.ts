import { expect } from "chai";
import { ethers } from "hardhat";
import { Status, newSession } from "./helpers/ctx";
import { UNANSWERED } from "./helpers/reference";

/** Ports of programs/decexam/tests/happy_path.rs. */
describe("DecExam lifecycle (happy_path.rs)", () => {
  it("walks a session from creation to a scored paper", async () => {
    const ctx = await newSession({ numSigners: 3, threshold: 2, questionCount: 5 });
    const candidate = ctx.newCandidate();
    const fund = ethers.parseEther("0.002");

    // The student's wallet gains exactly the funding; the contract keeps nothing.
    await expect(ctx.register(candidate.address, 1, "Alice", fund)).to.changeEtherBalances(
      [candidate, ctx.authority, ctx.exam],
      [fund, -fund, 0n]
    );

    expect((await ctx.session()).submissionsCount).to.equal(1n);
    const fresh = await ctx.exam.getCandidateByRoll(ctx.sessionId, 1);
    expect(fresh.exists).to.equal(true);
    expect(fresh.name).to.equal("Alice");
    expect(fresh.candidate).to.equal(candidate.address);
    expect(fresh.rollNumber).to.equal(1n);
    // A fresh paper is blank, not zeroed: 0 is a real answer.
    expect(fresh.answers).to.equal(`0x${"ff".repeat(5)}`);
    expect(fresh.timestamps.map(Number)).to.deep.equal([0, 0, 0, 0, 0]);
    expect(fresh.attempted).to.equal(false);

    await ctx.approve(0);
    await ctx.approve(1);
    await expect(ctx.unlock())
      .to.emit(ctx.exam, "SessionUnlocked")
      .withArgs(ctx.sessionId, 2, 2, (v: bigint) => v > 0n);
    expect((await ctx.session()).status).to.equal(Status.Unlocked);
    await expect(ctx.revealContentKey()).to.emit(ctx.exam, "ContentKeyRevealed");
    const unlocked = await ctx.session();
    expect(unlocked.contentKeyRevealed).to.equal(true);
    expect(unlocked.questionsDecryptionKey).to.equal(`0x${"05".repeat(32)}`);

    // Answer key is 0,1,2,3,0: three right, one wrong, one left blank.
    await ctx.answer(candidate, [
      [0, 0],
      [1, 1],
      [2, 2],
      [3, 9],
    ]);

    const paper = await ctx.candidateOf(candidate.address);
    expect(paper.answers).to.equal("0x00010209ff");
    expect(Number(paper.timestamps[0])).to.be.greaterThan(0);
    expect(Number(paper.timestamps[4])).to.equal(0, "unanswered carries no timestamp");
    expect(paper.attempted).to.equal(true);

    await ctx.submitTest(candidate);
    await ctx.warp(3601);
    await ctx.endTest();
    expect((await ctx.session()).status).to.equal(Status.Ended);
    await expect(ctx.revealKey()).to.emit(ctx.exam, "AnswerKeyRevealed").withArgs(ctx.sessionId, 5, (v: bigint) => v > 0n);
    const completed = await ctx.session();
    expect(completed.status).to.equal(Status.Completed);
    expect(completed.keyRevealed).to.equal(true);
    expect(completed.revealedAnswerKey).to.equal("0x0001020300");
    expect(completed.salt).to.equal(`0x${"07".repeat(32)}`);

    await ctx.openResults();
    await ctx.score(candidate.address);
    const scored = await ctx.candidateOf(candidate.address);
    expect(scored.scored).to.equal(true);
    expect(scored.score).to.equal(3n, "three correct, one wrong, one blank");
  });

  it("removing a student frees the roll number and the candidate", async () => {
    const ctx = await newSession({ questionCount: 5 });
    const candidate = ctx.newCandidate();
    await ctx.register(candidate.address, 1, "Alice");

    await expect(ctx.removeStudent(1)).to.emit(ctx.exam, "StudentRemoved").withArgs(ctx.sessionId, 1, (v: bigint) => v > 0n);

    expect((await ctx.session()).submissionsCount).to.equal(0n);
    expect((await ctx.exam.getCandidateByRoll(ctx.sessionId, 1)).exists).to.equal(false);
    expect((await ctx.candidateOf(candidate.address)).exists).to.equal(false);
    expect(await ctx.exam.rosterCount(ctx.sessionId)).to.equal(0n);

    // Both the roll number and the address are usable again.
    await ctx.register(candidate.address, 1, "Alice again");
    expect((await ctx.exam.getCandidateByRoll(ctx.sessionId, 1)).name).to.equal("Alice again");
  });

  it("an unused session can be closed", async () => {
    const ctx = await newSession({ questionCount: 5 });
    await expect(ctx.closeSession())
      .to.emit(ctx.exam, "SessionClosed")
      .withArgs(ctx.sessionId, ctx.authority.address, (v: bigint) => v > 0n);
    const closed = await ctx.session();
    expect(closed.exists).to.equal(false);
    expect(closed.closed).to.equal(true);
  });

  it("an answer can be cleared and stops scoring", async () => {
    const ctx = await newSession({ questionCount: 3 });
    const candidate = ctx.newCandidate();
    await ctx.register(candidate.address, 1, "Alice", ethers.parseEther("0.001"));
    await ctx.approve(0);
    await ctx.unlock();

    await ctx.answer(candidate, [
      [0, 0],
      [1, 1],
    ]);
    expect((await ctx.candidateOf(candidate.address)).answers).to.equal("0x0001ff");

    await ctx.answer(candidate, [[0, UNANSWERED]]);
    expect((await ctx.candidateOf(candidate.address)).answers).to.equal("0xff01ff");

    await ctx.warp(3601);
    await ctx.endTest();
    await ctx.revealKey();
    await ctx.openResults();
    await ctx.score(candidate.address);

    expect((await ctx.candidateOf(candidate.address)).score).to.equal(
      1n,
      "the cleared answer must not score, even though it was once correct"
    );
  });

  it("the answer key reveals in chunks", async () => {
    const ctx = await newSession({ questionCount: 6 });
    const candidate = ctx.newCandidate();
    await ctx.register(candidate.address, 1, "Alice");
    await ctx.approve(0);
    await ctx.unlock();
    await ctx.answer(candidate, [
      [0, 0],
      [1, 1],
      [2, 2],
    ]);
    await ctx.warp(3601);
    await ctx.endTest();

    await ctx.revealKeyChunk(0, ctx.answerKey.slice(0, 3));
    const partial = await ctx.session();
    expect(partial.keyRevealed).to.equal(false, "a partial key must not count as revealed");
    expect(partial.status).to.equal(Status.Ended);
    expect(partial.revealedAnswerKey).to.equal("0x000102");

    await ctx.revealKeyChunk(3, ctx.answerKey.slice(3));
    expect((await ctx.session()).keyRevealed).to.equal(true);
    expect((await ctx.session()).status).to.equal(Status.Completed);

    await ctx.openResults();
    await ctx.score(candidate.address);
    expect((await ctx.candidateOf(candidate.address)).score).to.equal(3n);
  });

  it("emits SessionInitialized and StudentRegistered with the Rust event fields", async () => {
    const ctx = await newSession({ questionCount: 4, name: "Midterm" });
    const [log] = await ctx.exam.queryFilter(ctx.exam.filters.SessionInitialized(ctx.sessionId));
    expect(log.args.authority).to.equal(ctx.authority.address);
    expect(log.args.name).to.equal("Midterm");
    expect(log.args.questionCount).to.equal(4n);
    expect(log.args.durationSeconds).to.equal(3600n);
    expect(log.args.questionsContentHash).to.equal(`0x${"01".repeat(32)}`);

    await expect(ctx.register(ctx.newCandidate().address, 42, "Bob"))
      .to.emit(ctx.exam, "StudentRegistered")
      .withArgs(ctx.sessionId, 42, false, (v: bigint) => v > 0n);
  });
});
