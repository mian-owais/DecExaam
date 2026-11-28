import { createHash, randomBytes } from "node:crypto";
import hre from "hardhat";
import type { DecExam } from "../typechain-types";
import { readDeployments } from "./lib/frontend";

/**
 * A complete exam against the deployed contract, in real time:
 * create -> register (funding the student) -> unlock -> reveal paper key
 * -> answer -> lock -> end -> approve + reveal answer key -> open ->
 * score -> publish -> verify the certificate on-chain.
 *
 *   npm run smoke:local    (after `npm run node` and `npm run deploy:local`)
 *   npm run smoke:fuji     (after `npm run deploy:fuji`)
 *
 * It stops at published results: reclaiming accounts needs the dispute
 * window to pass, and the minimum is a day. Costs a fraction of a test
 * AVAX. Every run uses a fresh test id, so it can be repeated.
 */

/** Long enough for four confirmed transactions (unlock, reveal, answer, lock) on a ~2s chain. */
const EXAM_SECONDS = 75;
const sha256 = (...parts: Uint8Array[]) => {
  const h = createHash("sha256");
  parts.forEach((p) => h.update(p));
  return new Uint8Array(h.digest());
};
const u32le = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v);
  return new Uint8Array(b);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { ethers, network } = hre;
  const { chainId } = await ethers.provider.getNetwork();
  const deployment = readDeployments()[String(chainId)];
  if (!deployment) throw new Error(`No deployment recorded for chain ${chainId}. Deploy first.`);

  const [teacher] = await ethers.getSigners();
  const exam = (await ethers.getContractAt("DecExam", deployment.address, teacher)) as unknown as DecExam;
  console.log(`DecExam ${deployment.address} on ${network.name} (chain ${chainId}), teacher ${teacher.address}`);

  const step = async (label: string, tx: Promise<{ hash: string; wait(): Promise<unknown> }>) => {
    const sent = await tx;
    await sent.wait();
    console.log(`  ok  ${label.padEnd(34)} ${sent.hash}`);
  };
  const chainNow = async () => (await ethers.provider.getBlock("latest"))!.timestamp;
  /** Waits until the chain's own clock has passed `timestamp`. */
  const waitUntilAfter = async (timestamp: number) => {
    for (;;) {
      if (network.name === "localhost" || network.name === "hardhat") {
        // A local node only advances when a block is mined.
        await ethers.provider.send("evm_mine", []);
      }
      if ((await chainNow()) > timestamp) return;
      await sleep(2000);
    }
  };

  // The commitments a browser would make before the exam.
  const answerKey = new Uint8Array([2, 0, 1, 3]);
  const salt = new Uint8Array(randomBytes(32));
  const contentKey = new Uint8Array(randomBytes(32));
  const answerKeyCommitment = sha256(
    new TextEncoder().encode("DECEXAM_KEY_V2"),
    u32le(answerKey.length),
    answerKey,
    salt
  );

  const testId = BigInt(Date.now());
  // "Latest block time" is only the chain's clock if a block was mined
  // recently. A local node may have sat idle, or had its clock moved
  // forward by a test, so mine one block to read the real time; on a
  // public chain take the later of its clock and ours.
  if (network.name === "localhost" || network.name === "hardhat") await ethers.provider.send("evm_mine", []);
  const startTime = Math.max(await chainNow(), Math.floor(Date.now() / 1000)) + 10;
  const sessionId = await exam.sessionIdOf(teacher.address, testId);
  console.log(`\nSession ${sessionId}`);

  await step(
    "initializeTestSession",
    exam.initializeTestSession({
      testId,
      name: "Smoke test",
      signers: [teacher.address],
      threshold: 1,
      revealThreshold: 1,
      startTime,
      questionCount: answerKey.length,
      durationSeconds: EXAM_SECONDS,
      disputeWindowSeconds: 24 * 60 * 60,
      questionsContentHash: ethers.hexlify(sha256(new TextEncoder().encode("paper"))),
      questionsUri: "store://smoke",
      contentKeyCommitment: ethers.hexlify(sha256(contentKey)),
      answerKeyCommitment: ethers.hexlify(answerKeyCommitment),
    })
  );

  // The student is a brand-new wallet with no funds: registration funds it.
  const student = ethers.Wallet.createRandom().connect(ethers.provider);
  const fund = ethers.parseEther("0.02");
  await step("registerStudent (+0.02 AVAX)", exam.registerStudent(sessionId, student.address, 1, "Smoke Student", { value: fund }));

  await step("approveUnlock", exam.approveUnlock(sessionId));
  await waitUntilAfter(startTime);
  await step("unlockSession", exam.unlockSession(sessionId));
  await step("revealContentKey", exam.revealContentKey(sessionId, ethers.hexlify(contentKey)));

  const asStudent = exam.connect(student);
  await step(
    "submitAnswers (student)",
    asStudent.submitAnswers(sessionId, [
      { questionIndex: 0, answer: 2 },
      { questionIndex: 1, answer: 0 },
      { questionIndex: 2, answer: 3 },
    ])
  );
  await step("submitTest (student)", asStudent.submitTest(sessionId));

  console.log(`  ..  waiting for the ${EXAM_SECONDS}s exam window to close`);
  await waitUntilAfter(startTime + EXAM_SECONDS);

  const call = (fn: string, args: unknown[]) => exam.interface.encodeFunctionData(fn as never, args as never);
  await step(
    "multicall end+approve+reveal",
    exam.multicall([
      call("endTest", [sessionId]),
      call("approveReveal", [sessionId]),
      call("revealAnswerKey", [sessionId, 0, ethers.hexlify(answerKey), ethers.hexlify(salt)]),
    ])
  );
  await step("openResults", exam.openResults(sessionId));
  await step("scoreSubmissions", exam.scoreSubmissions(sessionId, [student.address]));
  await step("publishResults", exam.publishResults(sessionId));

  const session = await exam.getSession(sessionId);
  const result = await exam.getCandidateByRoll(sessionId, 1);
  const spent = fund - (await ethers.provider.getBalance(student.address));
  console.log(`\nScore          ${result.score} / ${session.questionCount}  (expected 2)`);
  console.log(`Results root   ${session.resultsRoot}`);
  console.log(`Student spent  ${ethers.formatEther(spent)} AVAX on gas`);

  // A one-leaf tree: the proof is the sixteen empty-subtree roots.
  // Public RPCs cap an eth_getLogs range (100 blocks on Fuji's public
  // endpoint), so walk back from the head one window at a time: the leaf
  // was emitted moments ago.
  const LOG_WINDOW = 100;
  const head = await ethers.provider.getBlockNumber();
  const leafFilter = exam.filters.ResultLeafAppended(sessionId);
  const findLeaf = async () => {
    for (let to = head; to >= deployment.deployBlock && head - to < 5000; to -= LOG_WINDOW) {
      const from = Math.max(deployment.deployBlock, to - LOG_WINDOW + 1);
      const [found] = await exam.queryFilter(leafFilter, from, to);
      if (found) return found;
    }
    throw new Error("ResultLeafAppended not found in the last 5000 blocks");
  };
  const leafEvent = await findLeaf();
  const a = leafEvent.args;
  const tsLe = new Uint8Array(a.timestamps.length * 2);
  a.timestamps.forEach((t, i) => new DataView(tsLe.buffer).setUint16(i * 2, Number(t), true));
  const answers = ethers.getBytes(a.answers);
  const leaf = sha256(
    new Uint8Array([0]),
    ethers.getBytes(sessionId),
    ethers.getBytes(ethers.zeroPadValue(a.candidate, 32)),
    u32le(Number(a.rollNumber)),
    sha256(new TextEncoder().encode(a.name)),
    new Uint8Array([Number(a.questionCount), Number(a.score), a.attempted ? 1 : 0]),
    new Uint8Array([Number(a.timeTaken) & 0xff, Number(a.timeTaken) >> 8]),
    sha256(new TextEncoder().encode("DECEXAM_ANS_V2"), answers, tsLe)
  );
  const zeros = [new Uint8Array(32)];
  for (let h = 1; h < 16; h += 1) zeros.push(sha256(new Uint8Array([1]), zeros[h - 1], zeros[h - 1]));
  const verified = await exam.verifyResult(sessionId, ethers.hexlify(leaf), 0, zeros.map((z) => ethers.hexlify(z)));
  console.log(`Certificate    ${verified ? "verifies on-chain" : "FAILED to verify"}`);

  if (Number(result.score) !== 2 || !verified) throw new Error("Smoke test failed");
  console.log("\nSmoke test passed.");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
