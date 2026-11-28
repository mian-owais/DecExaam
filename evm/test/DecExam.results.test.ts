import { expect } from "chai";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { Ctx, MIN_DISPUTE_WINDOW_SECONDS, newSession } from "./helpers/ctx";
import * as ref from "./helpers/reference";

/** Ports of programs/decexam/tests/results.rs. */
describe("DecExam results (results.rs)", () => {
  /** The leaf a client would build for one candidate, from what the chain reports. */
  async function expectedLeaf(ctx: Ctx, address: string): Promise<Uint8Array> {
    const c = await ctx.candidateOf(address);
    const answers = ref.fromHex(c.answers);
    const timestamps = c.timestamps.map(Number);
    return ref.leafHash({
      testSession: ref.fromHex(ctx.sessionId),
      candidate: ref.addressWord(address),
      rollNumber: Number(c.rollNumber),
      name: c.name,
      questionCount: ctx.questionCount,
      score: Number(c.score),
      attempted: c.locked || answers.some((a) => a !== ref.UNANSWERED),
      timeTaken: Math.max(0, ...timestamps),
      answers,
      timestamps,
    });
  }

  async function finishedSession(): Promise<{ ctx: Ctx; candidate: HardhatEthersSigner }> {
    const ctx = await newSession({ questionCount: 4 });
    const candidate = ctx.newCandidate();
    await ctx.register(candidate.address, 1, "Alice");
    await ctx.approve(0);
    await ctx.unlock();
    await ctx.answer(candidate, [
      [0, 0],
      [1, 1],
    ]);
    await ctx.submitTest(candidate);
    await ctx.warp(3601);
    await ctx.endTest();
    await ctx.revealKey();
    await ctx.openResults();
    await ctx.score(candidate.address);
    await ctx.publishResults();
    return { ctx, candidate };
  }

  it("the whole cycle: create, sit, score, publish, wait out the window, reclaim", async () => {
    const ctx = await newSession({ questionCount: 4 });
    const candidate = ctx.newCandidate();
    await ctx.register(candidate.address, 1, "Alice");
    await ctx.approve(0);
    await ctx.unlock();
    await ctx.answer(candidate, [
      [0, 0],
      [1, 1],
      [2, 2],
    ]);
    await ctx.submitTest(candidate);
    await ctx.warp(3601);
    await ctx.endTest();
    await ctx.revealKey();

    await ctx.openResults();
    expect((await ctx.exam.getAccumulator(ctx.sessionId)).open).to.equal(true);
    await ctx.score(candidate.address);
    expect((await ctx.exam.getAccumulator(ctx.sessionId)).count).to.equal(1n);

    await expect(ctx.publishResults()).to.emit(ctx.exam, "ResultsPublished");
    const session = await ctx.session();
    expect(session.resultsCount).to.equal(1n);
    expect(session.resultsPublishedAt > 0n).to.equal(true);
    expect(session.resultsRoot).to.not.equal(`0x${"00".repeat(32)}`);
    // The accumulator is temporary scaffolding and goes at publish.
    const acc = await ctx.exam.getAccumulator(ctx.sessionId);
    expect(acc.open).to.equal(false);
    expect(acc.count).to.equal(0n);

    // Reclaim is refused until the window has actually passed.
    await expect(ctx.closeCandidate(1)).to.be.revertedWithCustomError(ctx.exam, "DisputeWindowOpen");
    await ctx.warp(MIN_DISPUTE_WINDOW_SECONDS + 1);
    await expect(ctx.closeCandidate(1)).to.emit(ctx.exam, "CandidateClosed").withArgs(ctx.sessionId, 1, (v: bigint) => v > 0n);

    expect((await ctx.exam.getCandidateByRoll(ctx.sessionId, 1)).exists).to.equal(false);
    expect((await ctx.candidateOf(candidate.address)).exists).to.equal(false);
    // The session itself stays: it is the permanent record, and the
    // count the root covers does not move.
    const after = await ctx.session();
    expect(after.exists).to.equal(true);
    expect(after.submissionsCount).to.equal(1n);
    expect(after.resultsRoot).to.equal(session.resultsRoot);
  });

  it("the published root matches a client rebuild, and each leaf event carries its preimage", async () => {
    const ctx = await newSession({ questionCount: 3 });
    const people: [number, string][] = [
      [1, "Alice"],
      [2, "Bob"],
      [3, "Carol"],
    ];
    const candidates = people.map(() => ctx.newCandidate());
    for (let i = 0; i < people.length; i += 1) await ctx.register(candidates[i].address, people[i][0], people[i][1]);

    await ctx.approve(0);
    await ctx.unlock();
    // Distinct papers, so each leaf differs in more than its name.
    await ctx.answer(candidates[0], [
      [0, 0],
      [1, 1],
      [2, 2],
    ]);
    await ctx.answer(candidates[1], [[0, 0]]);
    await ctx.submitTest(candidates[2]);

    await ctx.warp(3601);
    await ctx.endTest();
    await ctx.revealKey();
    await ctx.openResults();

    const leaves: Uint8Array[] = [];
    for (const c of candidates) {
      await ctx.score(c.address);
      leaves.push(await expectedLeaf(ctx, c.address));
    }

    await ctx.publishResults();
    const session = await ctx.session();
    expect(session.resultsRoot).to.equal(
      ref.hex0x(ref.publishedRootFromLeaves(leaves)),
      "the on-chain root must equal a client-side rebuild of the same leaves"
    );
    expect(session.resultsCount).to.equal(3n);

    // The events alone are enough to rebuild the same tree.
    const logs = await ctx.exam.queryFilter(ctx.exam.filters.ResultLeafAppended(ctx.sessionId));
    expect(logs.length).to.equal(3);
    const fromEvents = logs
      .sort((a, b) => Number(a.args.leafIndex - b.args.leafIndex))
      .map((l) =>
        ref.leafHash({
          testSession: ref.fromHex(l.args.testSession),
          candidate: ref.addressWord(l.args.candidate),
          rollNumber: Number(l.args.rollNumber),
          name: l.args.name,
          questionCount: Number(l.args.questionCount),
          score: Number(l.args.score),
          attempted: l.args.attempted,
          timeTaken: Number(l.args.timeTaken),
          answers: ref.fromHex(l.args.answers),
          timestamps: l.args.timestamps.map(Number),
        })
      );
    expect(ref.hex0x(ref.publishedRootFromLeaves(fromEvents))).to.equal(session.resultsRoot);
    expect(logs.map((l) => [Number(l.args.score), l.args.attempted])).to.deep.equal([
      [3, true],
      [1, true],
      [0, true], // locked a blank paper: attempted, nothing scored
    ]);

    // And each certificate verifies on-chain.
    for (let i = 0; i < leaves.length; i += 1) {
      const proof = ref.buildProof(leaves, i).map(ref.hex0x);
      expect(await ctx.exam.verifyResult(ctx.sessionId, ref.hex0x(leaves[i]), i, proof)).to.equal(true);
      expect(await ctx.exam.verifyResult(ctx.sessionId, ref.hex0x(leaves[i]), (i + 1) % 3, proof)).to.equal(false);
    }
  });

  it("a no-show is scored as not attempted", async () => {
    const ctx = await newSession({ questionCount: 2 });
    const c = ctx.newCandidate();
    await ctx.register(c.address, 1, "Absent");
    await ctx.runToEnded();
    await ctx.revealKey();
    await ctx.openResults();
    await expect(ctx.score(c.address))
      .to.emit(ctx.exam, "ResultLeafAppended")
      .withArgs(ctx.sessionId, 0, 1, c.address, "Absent", 0, 2, false, 0, "0xffff", [0n, 0n]);
  });

  it("results cannot be published with a student left out", async () => {
    const ctx = await newSession({ questionCount: 2 });
    const alice = ctx.newCandidate();
    const bob = ctx.newCandidate();
    await ctx.register(alice.address, 1, "Alice");
    await ctx.register(bob.address, 2, "Bob");
    await ctx.runToEnded();
    await ctx.revealKey();
    await ctx.openResults();

    await ctx.score(alice.address);
    await expect(ctx.publishResults()).to.be.revertedWithCustomError(ctx.exam, "ResultsIncomplete");
    await ctx.score(bob.address);
    await ctx.publishResults();
    expect((await ctx.session()).resultsCount).to.equal(2n);
  });

  it("a candidate cannot be scored twice or after publication", async () => {
    const ctx = await newSession({ questionCount: 2 });
    const alice = ctx.newCandidate();
    await ctx.register(alice.address, 1, "Alice");
    await ctx.runToEnded();
    await ctx.revealKey();
    await ctx.openResults();

    await ctx.score(alice.address);
    await expect(ctx.score(alice.address)).to.be.revertedWithCustomError(ctx.exam, "AlreadyScored");
    expect((await ctx.exam.getAccumulator(ctx.sessionId)).count).to.equal(1n, "a refused score must not append");

    await ctx.publishResults();
    await expect(ctx.publishResults()).to.be.revertedWithCustomError(ctx.exam, "ResultsNotOpened");
    await expect(ctx.openResults()).to.be.revertedWithCustomError(ctx.exam, "ResultsAlreadyPublished");
  });

  it("results open once, only after the key is revealed", async () => {
    const ctx = await newSession({ questionCount: 2 });
    await ctx.runToEnded();
    await expect(ctx.openResults()).to.be.revertedWithCustomError(ctx.exam, "KeyNotRevealed");
    await ctx.revealKey();
    await ctx.openResults();
    await expect(ctx.openResults()).to.be.revertedWithCustomError(ctx.exam, "ResultsAlreadyOpened");
  });

  it("a session with no students publishes an empty tree", async () => {
    const ctx = await newSession({ questionCount: 2 });
    await ctx.runToEnded();
    await ctx.revealKey();
    await ctx.openResults();
    await ctx.publishResults();
    const s = await ctx.session();
    expect(s.resultsCount).to.equal(0n);
    expect(s.resultsRoot).to.equal(ref.hex0x(ref.publishedRootFromLeaves([])));
  });

  it("the dispute window can be lengthened but never shortened", async () => {
    const ctx = await newSession({ questionCount: 2, disputeWindowSeconds: MIN_DISPUTE_WINDOW_SECONDS * 2 });
    const start = Number((await ctx.session()).disputeWindowSeconds);
    await expect(ctx.extendDisputeWindow(start - 1)).to.be.revertedWithCustomError(ctx.exam, "InvalidDisputeWindow");
    await expect(ctx.extendDisputeWindow(start)).to.be.revertedWithCustomError(ctx.exam, "InvalidDisputeWindow");
    await expect(ctx.extendDisputeWindow(180 * 86400 + 1)).to.be.revertedWithCustomError(
      ctx.exam,
      "InvalidDisputeWindow"
    );
    await ctx.extendDisputeWindow(start + 1);
    expect((await ctx.session()).disputeWindowSeconds).to.equal(BigInt(start + 1));
  });

  it("nothing can be reclaimed before results are published", async () => {
    const ctx = await newSession({ questionCount: 2 });
    const alice = ctx.newCandidate();
    await ctx.register(alice.address, 1, "Alice");
    await ctx.warp(MIN_DISPUTE_WINDOW_SECONDS * 10);
    await expect(ctx.closeCandidate(1)).to.be.revertedWithCustomError(ctx.exam, "ResultsNotPublished");
    await expect(ctx.closeCandidate(2)).to.be.revertedWithCustomError(ctx.exam, "NotRegistered");
    expect((await ctx.candidateOf(alice.address)).exists).to.equal(true);
  });

  it("scoring is impossible before results are opened", async () => {
    const ctx = await newSession({ questionCount: 2 });
    const alice = ctx.newCandidate();
    await ctx.register(alice.address, 1, "Alice");
    await ctx.runToEnded();
    await ctx.revealKey();
    await expect(ctx.score(alice.address)).to.be.revertedWithCustomError(ctx.exam, "ResultsNotOpened");
    await expect(ctx.score(ctx.outsider.address)).to.be.revertedWithCustomError(ctx.exam, "NotRegistered");
    await ctx.openResults();
    await ctx.score(alice.address);
  });

  it("ten candidates reclaim in one transaction", async () => {
    const ctx = await newSession({ questionCount: 2 });
    const candidates = Array.from({ length: 10 }, () => ctx.newCandidate());
    for (let i = 0; i < 10; i += 1) await ctx.register(candidates[i].address, i + 1, "Student");
    await ctx.runToEnded();
    await ctx.revealKey();
    await ctx.openResults();
    await ctx.exam.scoreSubmissions(
      ctx.sessionId,
      candidates.map((c) => c.address)
    );
    await ctx.publishResults();
    await ctx.warp(MIN_DISPUTE_WINDOW_SECONDS + 1);

    await ctx.exam.connect(ctx.outsider).closeCandidates(
      ctx.sessionId,
      candidates.map((_, i) => i + 1)
    );
    for (let i = 0; i < 10; i += 1) {
      expect((await ctx.exam.getCandidateByRoll(ctx.sessionId, i + 1)).exists).to.equal(false);
      expect((await ctx.candidateOf(candidates[i].address)).exists).to.equal(false);
    }
    expect(await ctx.exam.rosterCount(ctx.sessionId)).to.equal(0n);
  });

  it("a finished session can be closed after the dispute window, and only then", async () => {
    const { ctx } = await finishedSession();
    await expect(ctx.closeSession()).to.be.revertedWithCustomError(ctx.exam, "DisputeWindowOpen");
    expect((await ctx.session()).exists).to.equal(true);

    await ctx.warp(MIN_DISPUTE_WINDOW_SECONDS + 1);
    await ctx.closeCandidate(1);
    await ctx.closeSession();
    expect((await ctx.session()).exists).to.equal(false);
  });

  it("extending the window after publication keeps accounts open longer", async () => {
    const { ctx } = await finishedSession();
    await ctx.extendDisputeWindow(MIN_DISPUTE_WINDOW_SECONDS * 3);
    await ctx.warp(MIN_DISPUTE_WINDOW_SECONDS + 1);
    await expect(ctx.closeCandidate(1)).to.be.revertedWithCustomError(ctx.exam, "DisputeWindowOpen");
    await ctx.warp(MIN_DISPUTE_WINDOW_SECONDS * 2);
    await ctx.closeCandidate(1);
  });

  it("an unlocked session without published results cannot be closed", async () => {
    const ctx = await newSession({ questionCount: 2 });
    await ctx.approve(0);
    await ctx.unlock();
    await expect(ctx.closeSession()).to.be.revertedWithCustomError(ctx.exam, "AlreadyUnlocked");
    expect((await ctx.session()).exists).to.equal(true);
  });

  it("a draft that still has students cannot be closed", async () => {
    const ctx = await newSession({ questionCount: 2 });
    await ctx.register(ctx.newCandidate().address, 1, "Alice");
    await expect(ctx.closeSession()).to.be.revertedWithCustomError(ctx.exam, "SessionHasCandidates");
    await ctx.removeStudent(1);
    await ctx.closeSession();
  });
});
