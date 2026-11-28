import { expect } from "chai";
import { ethers } from "hardhat";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { MAX_STUDENT_FUND_WEI, MIN_DISPUTE_WINDOW_SECONDS, Status, newSession, sessionParams } from "./helpers/ctx";
import * as ref from "./helpers/reference";

/**
 * Behaviour that exists only on the EVM side: batch wrappers, multicall,
 * enumeration views, retired session ids, and the gas a student needs.
 */
describe("DecExam EVM adaptations", () => {
  const randomAddress = () => ethers.Wallet.createRandom().address;

  describe("registerStudents", () => {
    it("registers a class in one transaction and forwards each student's funding", async () => {
      const ctx = await newSession({ questionCount: 20 });
      const fund = ethers.parseEther("0.01");
      const students = Array.from({ length: 30 }, (_, i) => ({
        candidate: randomAddress(),
        rollNumber: i + 1,
        name: `Student ${i + 1}`,
        fundWei: fund,
      }));

      const tx = ctx.exam.connect(ctx.authority).registerStudents(ctx.sessionId, students, { value: fund * 30n });
      await expect(tx).to.changeEtherBalances([ctx.authority, ctx.exam], [-(fund * 30n), 0n]);

      expect((await ctx.session()).submissionsCount).to.equal(30n);
      expect(await ctx.exam.rosterCount(ctx.sessionId)).to.equal(30n);
      expect(await ethers.provider.getBalance(students[7].candidate)).to.equal(fund);
      const logs = await ctx.exam.queryFilter(ctx.exam.filters.StudentRegistered(ctx.sessionId));
      expect(logs.length).to.equal(30);
    });

    it("is atomic: one bad row reverts the whole batch", async () => {
      const ctx = await newSession();
      const rows = [
        { candidate: randomAddress(), rollNumber: 1, name: "A", fundWei: 0n },
        { candidate: randomAddress(), rollNumber: 1, name: "B", fundWei: 0n },
      ];
      await expect(
        ctx.exam.connect(ctx.authority).registerStudents(ctx.sessionId, rows)
      ).to.be.revertedWithCustomError(ctx.exam, "RollNumberTaken");
      expect((await ctx.session()).submissionsCount).to.equal(0n);
    });

    it("requires msg.value to equal the funding requested, and caps each row", async () => {
      const ctx = await newSession();
      const row = (fundWei: bigint) => [{ candidate: randomAddress(), rollNumber: 1, name: "A", fundWei }];
      const exam = ctx.exam.connect(ctx.authority);
      await expect(exam.registerStudents(ctx.sessionId, row(5n), { value: 4n })).to.be.revertedWithCustomError(
        ctx.exam,
        "FundingMismatch"
      );
      await expect(exam.registerStudents(ctx.sessionId, row(0n), { value: 1n })).to.be.revertedWithCustomError(
        ctx.exam,
        "FundingMismatch"
      );
      await expect(
        exam.registerStudents(ctx.sessionId, row(MAX_STUDENT_FUND_WEI + 1n), { value: MAX_STUDENT_FUND_WEI + 1n })
      ).to.be.revertedWithCustomError(ctx.exam, "FundingTooLarge");
    });

    it("refuses the zero address and a candidate that cannot receive funds", async () => {
      const ctx = await newSession();
      await expect(ctx.register(ethers.ZeroAddress, 1, "Nobody")).to.be.revertedWithCustomError(
        ctx.exam,
        "InvalidCandidate"
      );
      // The contract itself has no receive function.
      await expect(ctx.register(await ctx.exam.getAddress(), 1, "Sink", 1n)).to.be.revertedWithCustomError(
        ctx.exam,
        "FundingTransferFailed"
      );
    });
  });

  describe("scoreSubmissions", () => {
    it("scores a class in one transaction and builds the same tree as one-by-one scoring", async () => {
      const ctx = await newSession({ questionCount: 4 });
      const candidates = Array.from({ length: 8 }, () => ctx.newCandidate());
      for (let i = 0; i < 8; i += 1) await ctx.register(candidates[i].address, i + 1, `S${i}`);
      await ctx.approve(0);
      await ctx.unlock();
      for (let i = 0; i < 8; i += 1) await ctx.answer(candidates[i], [[i % 4, i % 4]]);
      await ctx.warp(3601);
      await ctx.endTest();
      await ctx.revealKey();
      await ctx.openResults();

      await ctx.exam.scoreSubmissions(
        ctx.sessionId,
        candidates.map((c) => c.address)
      );
      await ctx.publishResults();

      const logs = await ctx.exam.queryFilter(ctx.exam.filters.ResultLeafAppended(ctx.sessionId));
      expect(logs.map((l) => Number(l.args.leafIndex))).to.deep.equal([0, 1, 2, 3, 4, 5, 6, 7]);
      expect(logs.every((l) => l.args.score === 1n)).to.equal(true);
      const leaves = logs.map((l) =>
        ref.leafHash({
          testSession: ref.fromHex(ctx.sessionId),
          candidate: ref.addressWord(l.args.candidate),
          rollNumber: Number(l.args.rollNumber),
          name: l.args.name,
          questionCount: 4,
          score: Number(l.args.score),
          attempted: l.args.attempted,
          timeTaken: Number(l.args.timeTaken),
          answers: ref.fromHex(l.args.answers),
          timestamps: l.args.timestamps.map(Number),
        })
      );
      expect((await ctx.session()).resultsRoot).to.equal(ref.hex0x(ref.publishedRootFromLeaves(leaves)));
    });

    it("is atomic: an already scored candidate reverts the batch", async () => {
      const ctx = await newSession({ questionCount: 2 });
      const [a, b] = [ctx.newCandidate(), ctx.newCandidate()];
      await ctx.register(a.address, 1, "A");
      await ctx.register(b.address, 2, "B");
      await ctx.runToEnded();
      await ctx.revealKey();
      await ctx.openResults();
      await ctx.score(a.address);
      await expect(ctx.exam.scoreSubmissions(ctx.sessionId, [b.address, a.address])).to.be.revertedWithCustomError(
        ctx.exam,
        "AlreadyScored"
      );
      expect((await ctx.candidateOf(b.address)).scored).to.equal(false);
    });
  });

  describe("multicall", () => {
    it("bundles unlock + reveal content key, and end + approve + reveal answer key", async () => {
      // The authority is also the only signer, as for a solo teacher.
      const ctx = await newSession({ questionCount: 4 });
      const exam = ctx.exam.connect(ctx.authority);
      const params = sessionParams([ctx.authority.address], await time.latest(), { testId: 2n, questionCount: 4 }, {
        contentKeyCommitment: ref.hex0x(ref.sha256(ctx.contentKey)),
        answerKeyCommitment: ref.hex0x(ref.answerKeyCommitment(ctx.answerKey, ctx.salt)),
      });
      await exam.initializeTestSession(params);
      const id = await exam.sessionIdOf(ctx.authority.address, 2n);
      const call = (fn: string, args: unknown[]) => exam.interface.encodeFunctionData(fn as never, args as never);

      await exam.multicall([
        call("approveUnlock", [id]),
        call("unlockSession", [id]),
        call("revealContentKey", [id, ref.hex0x(ctx.contentKey)]),
      ]);
      let s = await exam.getSession(id);
      expect(s.status).to.equal(Status.Unlocked);
      expect(s.contentKeyRevealed).to.equal(true);

      await time.increase(3601);
      await exam.multicall([
        call("endTest", [id]),
        call("approveReveal", [id]),
        call("revealAnswerKey", [id, 0, ref.hex0x(ctx.answerKey), ref.hex0x(ctx.salt)]),
        call("openResults", [id]),
        call("publishResults", [id]),
      ]);
      s = await exam.getSession(id);
      expect(s.status).to.equal(Status.Completed);
      expect(s.resultsPublishedAt > 0n).to.equal(true);
    });

    it("keeps the caller's identity and bubbles the inner error, reverting the bundle", async () => {
      const ctx = await newSession();
      const call = (fn: string, args: unknown[]) => ctx.exam.interface.encodeFunctionData(fn as never, args as never);
      // The outsider is not a listed signer: the bundle fails as a whole.
      await expect(
        ctx.exam.connect(ctx.outsider).multicall([call("approveUnlock", [ctx.sessionId])])
      ).to.be.revertedWithCustomError(ctx.exam, "UnauthorizedSigner");
      await expect(
        ctx.exam
          .connect(ctx.signers[0])
          .multicall([call("approveUnlock", [ctx.sessionId]), call("endTest", [ctx.sessionId])])
      ).to.be.revertedWithCustomError(ctx.exam, "SessionNotUnlocked");
      expect((await ctx.session()).approvalBitmap).to.equal(0n);
    });
  });

  describe("session ids", () => {
    it("depend on the authority, the test id, the chain and the contract", async () => {
      const a = await newSession();
      const b = await newSession();
      const id = await a.exam.sessionIdOf(a.authority.address, 1n);
      expect(id).to.equal(a.sessionId);
      expect(await a.exam.sessionIdOf(a.authority.address, 2n)).to.not.equal(id);
      expect(await a.exam.sessionIdOf(a.outsider.address, 1n)).to.not.equal(id);
      // Same authority and test id on another deployment: a different id.
      expect(b.sessionId).to.not.equal(id);

      const { chainId } = await ethers.provider.getNetwork();
      const expected = ethers.sha256(
        ethers.solidityPacked(
          ["string", "uint256", "address", "address", "uint64"],
          ["DECEXAM_SESSION_V1", chainId, await a.exam.getAddress(), a.authority.address, 1n]
        )
      );
      expect(id).to.equal(expected);
    });

    it("a closed session id can never be reused", async () => {
      const ctx = await newSession();
      await ctx.closeSession();
      const params = sessionParams([ctx.signers[0].address], await time.latest(), {}, {
        contentKeyCommitment: ref.hex0x(ref.filled(4)),
        answerKeyCommitment: ref.hex0x(ref.filled(2)),
      });
      await expect(ctx.exam.connect(ctx.authority).initializeTestSession(params)).to.be.revertedWithCustomError(
        ctx.exam,
        "SessionIdRetired"
      );
      await expect(ctx.register(randomAddress(), 1, "A")).to.be.revertedWithCustomError(ctx.exam, "SessionNotFound");
      // A new test id works as usual.
      await ctx.exam.connect(ctx.authority).initializeTestSession({ ...params, testId: 2n });
    });
  });

  describe("views", () => {
    it("enumerates sessions overall and by authority, with paging", async () => {
      const ctx = await newSession({ testId: 1n });
      for (const testId of [2n, 3n]) {
        const p = sessionParams([ctx.signers[0].address], await time.latest(), { testId, name: `T${testId}` }, {
          contentKeyCommitment: ref.hex0x(ref.filled(4)),
          answerKeyCommitment: ref.hex0x(ref.filled(2)),
        });
        await ctx.exam.connect(testId === 2n ? ctx.authority : ctx.outsider).initializeTestSession(p);
      }

      expect(await ctx.exam.sessionCount()).to.equal(3n);
      expect(await ctx.exam.sessionCountByAuthority(ctx.authority.address)).to.equal(2n);
      expect(await ctx.exam.sessionCountByAuthority(ctx.outsider.address)).to.equal(1n);

      const all = await ctx.exam.getSessionIds(0, 100);
      expect(all.length).to.equal(3);
      expect(all[0]).to.equal(ctx.sessionId);
      expect(await ctx.exam.getSessionIds(1, 1)).to.deep.equal([all[1]]);
      expect(await ctx.exam.getSessionIds(3, 10)).to.deep.equal([]);
      expect(await ctx.exam.getSessionIds(2, ethers.MaxUint256)).to.deep.equal([all[2]]);
      expect(await ctx.exam.getSessionIdsByAuthority(ctx.authority.address, 0, 10)).to.deep.equal([all[0], all[1]]);

      const page = await ctx.exam.getSessions(0, 10);
      expect(page.map((s) => s.name)).to.deep.equal(["mock v2 session", "T2", "T3"]);
      expect(page.map((s) => s.testId)).to.deep.equal([1n, 2n, 3n]);
      expect(page[2].authority).to.equal(ctx.outsider.address);
      expect(page[0].signers).to.deep.equal([ctx.signers[0].address]);

      // A closed session stays in the list, flagged.
      await ctx.closeSession();
      const after = await ctx.exam.getSessions(0, 10);
      expect([after[0].exists, after[0].closed]).to.deep.equal([false, true]);
      expect(after[1].exists).to.equal(true);
    });

    it("lists a roster with paging and survives removals", async () => {
      const ctx = await newSession({ questionCount: 3 });
      const addrs = [10, 20, 30, 40].map(() => randomAddress());
      await ctx.exam.connect(ctx.authority).registerStudents(
        ctx.sessionId,
        addrs.map((candidate, i) => ({ candidate, rollNumber: (i + 1) * 10, name: `N${i}`, fundWei: 0n }))
      );
      let roster = await ctx.exam.getRoster(ctx.sessionId, 0, 100);
      expect(roster.map((r) => Number(r.rollNumber))).to.deep.equal([10, 20, 30, 40]);
      expect(roster[2].candidate).to.equal(addrs[2]);
      expect(roster[2].name).to.equal("N2");
      expect((await ctx.exam.getRoster(ctx.sessionId, 1, 2)).map((r) => Number(r.rollNumber))).to.deep.equal([20, 30]);
      expect(await ctx.exam.getRoster(ctx.sessionId, 9, 2)).to.deep.equal([]);
      expect((await ctx.exam.getRoster(ctx.sessionId, 3, ethers.MaxUint256)).length).to.equal(1);

      await ctx.removeStudent(20);
      roster = await ctx.exam.getRoster(ctx.sessionId, 0, 100);
      expect(roster.map((r) => Number(r.rollNumber)).sort((a, b) => a - b)).to.deep.equal([10, 30, 40]);
      await ctx.removeStudent(40);
      await ctx.removeStudent(10);
      roster = await ctx.exam.getRoster(ctx.sessionId, 0, 100);
      expect(roster.map((r) => Number(r.rollNumber))).to.deep.equal([30]);
      expect((await ctx.exam.getCandidateByRoll(ctx.sessionId, 30)).candidate).to.equal(addrs[2]);
      await ctx.removeStudent(30);
      expect(await ctx.exam.rosterCount(ctx.sessionId)).to.equal(0n);
    });

    it("the roster reports progress: attempted, locked, scored", async () => {
      const ctx = await newSession({ questionCount: 2 });
      const [a, b, c] = [ctx.newCandidate(), ctx.newCandidate(), ctx.newCandidate()];
      await ctx.register(a.address, 1, "Answers");
      await ctx.register(b.address, 2, "Locks blank");
      await ctx.register(c.address, 3, "No-show");
      await ctx.approve(0);
      await ctx.unlock();
      await ctx.answer(a, [[0, 0]]);
      await ctx.submitTest(b);
      const roster = await ctx.exam.getRoster(ctx.sessionId, 0, 10);
      expect(roster.map((r) => [r.attempted, r.locked, r.scored])).to.deep.equal([
        [true, false, false],
        [true, true, false],
        [false, false, false],
      ]);
    });

    it("finds the sessions a roll number is registered in", async () => {
      const ctx = await newSession({ testId: 1n });
      const p = sessionParams([ctx.signers[0].address], await time.latest(), { testId: 2n }, {
        contentKeyCommitment: ref.hex0x(ref.filled(4)),
        answerKeyCommitment: ref.hex0x(ref.filled(2)),
      });
      await ctx.exam.connect(ctx.authority).initializeTestSession(p);
      const second = await ctx.exam.sessionIdOf(ctx.authority.address, 2n);
      await ctx.register(randomAddress(), 7, "Alice");
      await ctx.exam.connect(ctx.authority).registerStudent(second, randomAddress(), 7, "Someone Else");
      await ctx.exam.connect(ctx.authority).registerStudent(second, randomAddress(), 8, "Bob");

      const [ids, names] = await ctx.exam.findRegistrations(7, 0, 100);
      expect(ids).to.deep.equal([ctx.sessionId, second]);
      expect(names).to.deep.equal(["Alice", "Someone Else"]);
      const [ids8] = await ctx.exam.findRegistrations(8, 0, 100);
      expect(ids8).to.deep.equal([second]);
      expect((await ctx.exam.findRegistrations(9, 0, 100))[0]).to.deep.equal([]);
      expect((await ctx.exam.findRegistrations(7, 1, 100))[0]).to.deep.equal([second]);
    });

    it("exposes the program constants", async () => {
      const ctx = await newSession();
      expect(await ctx.exam.MAX_SIGNERS()).to.equal(5n);
      expect(await ctx.exam.MAX_QUESTIONS()).to.equal(120n);
      expect(await ctx.exam.MAX_URI_LEN()).to.equal(200n);
      expect(await ctx.exam.MAX_STUDENT_NAME_LEN()).to.equal(64n);
      expect(await ctx.exam.MAX_SESSION_NAME_LEN()).to.equal(80n);
      expect(await ctx.exam.MIN_DISPUTE_WINDOW_SECONDS()).to.equal(BigInt(MIN_DISPUTE_WINDOW_SECONDS));
      expect(await ctx.exam.MAX_DURATION_SECONDS()).to.equal(65535n);
      expect(await ctx.exam.UNANSWERED()).to.equal(255n);
      expect(await ctx.exam.TREE_DEPTH()).to.equal(16n);
      expect(await ctx.exam.maxStudentFundWei()).to.equal(MAX_STUDENT_FUND_WEI);
    });
  });

  /**
   * Not an assertion on exact numbers: a measurement, printed so the
   * per-student funding figure can be judged rather than guessed at.
   * The one assertion is the one that matters: a student funded at the
   * cap can sit a worst-case paper many times over.
   */
  it("gas: a worst-case 120-question exam, and what a student must be funded with", async () => {
    const ctx = await newSession({ questionCount: 120 });
    const student = ctx.newCandidate();
    const gasOf = async (tx: Promise<{ wait(): Promise<{ gasUsed: bigint } | null> }>) =>
      (await (await tx).wait())!.gasUsed;

    const rows: [string, bigint][] = [];
    rows.push(["registerStudent", await gasOf(ctx.register(student.address, 1, "Alice Example"))]);
    const batch = Array.from({ length: 20 }, (_, i) => ({
      candidate: randomAddress(),
      rollNumber: 100 + i,
      name: "Batch Student",
      fundWei: 0n,
    }));
    const batchGas = await gasOf(ctx.exam.connect(ctx.authority).registerStudents(ctx.sessionId, batch));
    rows.push(["registerStudents (per student, x20)", batchGas / 20n]);

    await ctx.approve(0);
    await ctx.unlock();

    let studentGas = 0n;
    const first = await gasOf(ctx.answer(student, [[0, 1]]));
    const again = await gasOf(ctx.answer(student, [[0, 2]]));
    const all = await gasOf(ctx.answer(student, Array.from({ length: 120 }, (_, i) => [i, i % 4] as [number, number])));
    const lock = await gasOf(ctx.submitTest(student));
    rows.push(["submitAnswers (1 answer, first)", first]);
    rows.push(["submitAnswers (1 answer, change)", again]);
    rows.push(["submitAnswers (all 120)", all]);
    rows.push(["submitTest", lock]);
    // A student who saves every answer individually, changes each once, then locks.
    studentGas = 120n * first + 120n * again + lock;

    await ctx.warp(3601);
    rows.push(["endTest", await gasOf(ctx.endTest())]);
    await ctx.approveReveal(0);
    rows.push(["revealAnswerKey (120)", await gasOf(ctx.revealKeyChunkUnapproved(0, ctx.answerKey))]);
    rows.push(["openResults", await gasOf(ctx.openResults())]);
    rows.push(["scoreSubmission", await gasOf(ctx.score(student.address))]);
    const scoreBatch = await gasOf(
      ctx.exam.scoreSubmissions(
        ctx.sessionId,
        batch.map((b) => b.candidate)
      )
    );
    rows.push(["scoreSubmissions (per student, x20)", scoreBatch / 20n]);
    rows.push(["publishResults", await gasOf(ctx.publishResults())]);
    await ctx.warp(MIN_DISPUTE_WINDOW_SECONDS + 1);
    rows.push(["closeCandidate", await gasOf(ctx.closeCandidate(1))]);

    console.log("\n      gas, 120-question session");
    for (const [name, gas] of rows) console.log(`        ${name.padEnd(38)} ${gas.toString().padStart(9)}`);
    console.log(`        ${"student worst case (240 saves + lock)".padEnd(38)} ${studentGas.toString().padStart(9)}`);
    // Price that would exhaust the 0.05 AVAX cap for that worst-case student.
    const breakEvenGwei = Number(MAX_STUDENT_FUND_WEI / studentGas) / 1e9;
    console.log(`        cap of 0.05 AVAX covers it up to ${breakEvenGwei.toFixed(1)} gwei per gas\n`);

    // Fuji's base fee is far below 1 gwei; 25 gwei was the old fixed floor.
    expect(studentGas * ethers.parseUnits("2", "gwei") < MAX_STUDENT_FUND_WEI).to.equal(true);
    // One registration batch of 20 worst-case students fits comfortably in a block.
    expect(batchGas < 8_000_000n).to.equal(true);
  });
});
