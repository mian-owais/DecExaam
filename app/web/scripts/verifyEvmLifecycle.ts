/**
 * Drives a complete exam on an EVM chain through the SAME client layer
 * the pages use (src/evm), and checks the outcome rather than just that
 * each transaction confirmed. The EVM counterpart of verifyLifecycle.ts.
 *
 * Create -> register a class with exam codes (one transaction, funding
 * each derived wallet) -> unlock + reveal paper key (one bundle) ->
 * students answer from wallets rebuilt from their codes -> end + approve
 * + reveal answer key (one bundle) -> open -> score -> publish ->
 * rebuild the tree from events -> verify every certificate offline and
 * on-chain.
 *
 * Why this exists next to the contract's own tests: those prove the
 * contract is right. This proves the browser's code agrees with it: the
 * session id, the exam-code wallets, the answer-key commitment built by
 * answerKey.ts, and the leaves merkleResults.ts hashes.
 *
 *     npm run verify:evm                 against a local Hardhat node
 *     EVM_NETWORK=fuji EVM_PRIVATE_KEY=0x... npm run verify:evm
 *
 * Locally: `npm run node` and `npm run deploy:local` in evm/ first.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { NonceManager, Wallet, formatEther, parseEther } from "ethers";
import { generateExamCode } from "../src/examCode";
import { answerKeyCommitment } from "../src/answerKey";
import {
  NETWORKS,
  TestStatus,
  bundle,
  computeSessionId,
  decExam,
  decExamErrorName,
  fetchRoster,
  isEvmNetworkName,
  loadResultTree,
  proofForRoll,
  readProvider,
  registerStudentsInChunks,
  requireDeployment,
  scoreSubmissionsInChunks,
  toHex,
  verifyResultOnChain,
  verifyResultProof,
  fromHex,
} from "../src/evm/index";
import { deriveStudentWallet } from "../src/evm/studentWallet";

/** Hardhat's first well-known development account. Public knowledge: never fund it on a real network. */
const HARDHAT_DEV_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const networkName = process.env.EVM_NETWORK ?? "localhost";
if (!isEvmNetworkName(networkName)) throw new Error(`EVM_NETWORK must be "localhost" or "fuji"`);
const network = NETWORKS[networkName];
const isLocal = networkName === "localhost";
const privateKey = process.env.EVM_PRIVATE_KEY ?? (isLocal ? HARDHAT_DEV_KEY : undefined);
if (!privateKey) throw new Error("Set EVM_PRIVATE_KEY to a funded Fuji wallet");

const provider = readProvider(network);
const teacher = new NonceManager(new Wallet(privateKey, provider));
const teacherAddress = await teacher.getAddress();
const deployment = requireDeployment(network);
const exam = decExam(network, teacher);

const EXAM_SECONDS = isLocal ? 600 : 90;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chainNow = async () => (await provider.getBlock("latest"))!.timestamp;
const ok = (label: string) => console.log(`  ok  ${label}`);

/** Lets time pass on the chain: instantly on a local node, by waiting on a real one. */
async function passTime(untilAfter: number) {
  if (isLocal) {
    // An idle local node's clock can already be past the target.
    if ((await chainNow()) <= untilAfter) {
      await provider.send("evm_setNextBlockTimestamp", [untilAfter + 1]);
      await provider.send("evm_mine", []);
    }
    return;
  }
  while ((await chainNow()) <= untilAfter) await sleep(2000);
}

console.log(`DecExam ${deployment.address} on ${network.label}, teacher ${teacherAddress}`);

/* ---- create ------------------------------------------------------ */

const testId = BigInt(Date.now());
const sessionId = computeSessionId(network.chainId, deployment.address, teacherAddress, testId);
assert.equal(sessionId, await exam.sessionIdOf(teacherAddress, testId), "client and contract disagree on the session id");

const key = new Uint8Array([1, 0, 3, 2, 1]);
const salt = new Uint8Array(randomBytes(32));
const contentKey = new Uint8Array(randomBytes(32));
const contentKeyCommitment = new Uint8Array(await crypto.subtle.digest("SHA-256", contentKey));
// "Latest block time" is only the chain's clock if a block was mined
// recently. A local node may have sat idle, or had its clock moved forward
// by an earlier run, so mine one block to read the real time; on a public
// chain take the later of its clock and ours.
if (isLocal) await provider.send("evm_mine", []);
const startTime = Math.max(await chainNow(), Math.floor(Date.now() / 1000)) + 15;

await (
  await exam.initializeTestSession({
    testId,
    name: "EVM lifecycle check",
    signers: [teacherAddress],
    threshold: 1,
    revealThreshold: 1,
    startTime,
    questionCount: key.length,
    durationSeconds: EXAM_SECONDS,
    disputeWindowSeconds: 24 * 60 * 60,
    questionsContentHash: toHex(new Uint8Array(32).fill(1)),
    questionsUri: "store://lifecycle-check",
    contentKeyCommitment: toHex(contentKeyCommitment),
    answerKeyCommitment: toHex(await answerKeyCommitment(key, salt)),
  })
).wait();
ok(`session ${sessionId}`);

/* ---- register with exam codes ------------------------------------ */

// [name, answers as [question, option]]. Expected scores against `key`: 5, 2, 0.
const plan: [string, [number, number][]][] = [
  ["Alice", [[0, 1], [1, 0], [2, 3], [3, 2], [4, 1]]],
  ["Bob", [[0, 1], [1, 0], [2, 0]]],
  ["Carol (no-show)", []],
];
const fundWei = parseEther("0.01");
const students = await Promise.all(
  plan.map(async ([name], i) => {
    const code = generateExamCode();
    return { name, rollNumber: i + 1, code, wallet: await deriveStudentWallet(sessionId, i + 1, code) };
  })
);
await registerStudentsInChunks(
  exam,
  sessionId,
  students.map((s) => ({ candidate: s.wallet.address, rollNumber: s.rollNumber, name: s.name, fundWei }))
);
const roster = await fetchRoster(exam, sessionId);
assert.deepEqual(roster.map((r) => [Number(r.rollNumber), r.name, r.candidate]), students.map((s) => [s.rollNumber, s.name, s.wallet.address]));
assert.equal(await provider.getBalance(students[0].wallet.address), fundWei);
ok(`${students.length} students registered and funded in one transaction`);

// A wrong code derives a wallet the contract has never heard of.
const impostor = (await deriveStudentWallet(sessionId, 1, generateExamCode())).connect(provider);
assert.equal((await exam.getCandidate(sessionId, impostor.address)).exists, false);

/* ---- unlock + reveal paper key, as one bundle --------------------- */

await passTime(startTime);
await (
  await exam.multicall(
    bundle(exam, [
      ["approveUnlock", [sessionId]],
      ["unlockSession", [sessionId]],
      ["revealContentKey", [sessionId, toHex(contentKey)]],
    ])
  )
).wait();
let session = await exam.getSession(sessionId);
assert.equal(Number(session.status), TestStatus.Unlocked);
assert.equal(session.questionsDecryptionKey, toHex(contentKey));
ok("unlocked and paper key revealed in one bundle");

/* ---- students sit the paper --------------------------------------- */

for (let i = 0; i < students.length; i += 1) {
  const answers = plan[i][1];
  if (answers.length === 0) continue;
  // Rebuilt from the code alone, as a student's browser does.
  const wallet = (await deriveStudentWallet(sessionId, students[i].rollNumber, students[i].code)).connect(provider);
  const asStudent = decExam(network, new NonceManager(wallet));
  await (await asStudent.submitAnswers(sessionId, answers.map(([questionIndex, answer]) => ({ questionIndex, answer })))).wait();
  if (i === 0) {
    await (await asStudent.submitTest(sessionId)).wait();
    // The page treats a second lock as success by matching this name.
    const again = await asStudent.submitTest.staticCall(sessionId).catch((e: unknown) => e);
    assert.equal(decExamErrorName(again), "AlreadyLocked");
  }
}
const spent = fundWei - (await provider.getBalance(students[0].wallet.address));
ok(`papers submitted; Alice spent ${formatEther(spent)} AVAX of her ${formatEther(fundWei)} AVAX`);

/* ---- end, reveal, score, publish ----------------------------------- */

await passTime(startTime + EXAM_SECONDS);
await (
  await exam.multicall(
    bundle(exam, [
      ["endTest", [sessionId]],
      ["approveReveal", [sessionId]],
      ["revealAnswerKey", [sessionId, 0, toHex(key), toHex(salt)]],
      ["openResults", [sessionId]],
    ])
  )
).wait();
await scoreSubmissionsInChunks(exam, sessionId, students.map((s) => s.wallet.address));
await (await exam.publishResults(sessionId)).wait();

session = await exam.getSession(sessionId);
assert.equal(Number(session.status), TestStatus.Completed);
assert.equal(session.revealedAnswerKey, toHex(key));
// What the results page does: recompute the commitment from the revealed key and salt.
assert.equal(toHex(await answerKeyCommitment(fromHex(session.revealedAnswerKey), fromHex(session.salt))), session.answerKeyCommitment);
const scores = (await fetchRoster(exam, sessionId)).map((r) => Number(r.score));
assert.deepEqual(scores, [5, 2, 0]);
ok(`scored ${scores.join(", ")} and published root ${session.resultsRoot}`);

/* ---- certificates --------------------------------------------------- */

const head = await provider.getBlockNumber();
const tree = await loadResultTree(exam, sessionId, {
  // The leaves were emitted moments ago; a real page starts at the deploy block.
  fromBlock: Math.max(deployment.deployBlock, head - 500),
  maxLogRange: network.maxLogRange,
});
assert.equal(tree.count, 3);
for (const s of students) {
  const proof = proofForRoll(tree, s.rollNumber);
  assert.ok(proof, `no proof for roll ${s.rollNumber}`);
  assert.equal(proof.leaf.candidateAddress, s.wallet.address);
  assert.ok(verifyResultProof(proof, fromHex(session.resultsRoot)), "offline verification failed");
  assert.ok(await verifyResultOnChain(exam, sessionId, proof), "on-chain verification failed");
  // A certificate altered by one mark must fail both ways.
  const forged = { ...proof, leaf: { ...proof.leaf, score: proof.leaf.score + 1 } };
  assert.equal(verifyResultProof(forged, fromHex(session.resultsRoot)), false);
  assert.equal(await verifyResultOnChain(exam, sessionId, forged), false);
}
assert.deepEqual(tree.leaves.map((l) => l.attempted), [true, true, false]);
ok("every certificate verifies offline and on-chain; a forged one fails both");

console.log("\nEVM lifecycle check passed.");
