/**
 * Drives the decexam program through its entire instruction set against a
 * running local validator: session setup, multi-sig unlock, sequential
 * question release + candidate submission, ending the test, revealing the
 * answer key against its on-chain commitment, and scoring.
 *
 * Prerequisites:
 *   1. `npm install` in this directory
 *   2. In one terminal: `npm run validator` (leave it running)
 *   3. In another:      `npm run demo`
 */
import * as anchor from "@coral-xyz/anchor";
import { Keypair } from "@solana/web3.js";
import {
  airdrop,
  chainTime,
  describeError,
  programAs,
  sha256,
  sleep,
  submissionPda,
  testSessionPda,
} from "./util";

const QUESTION_COUNT = 3;
const REVEAL_WINDOW_SECONDS = 5;
const THRESHOLD = 2;

// The exam's correct answers, kept secret client-side until reveal_answer_key.
const ANSWER_KEY = [1, 2, 3];
// What the candidate actually submits: correct, wrong, correct -> score 2.
const CANDIDATE_ANSWERS = [1, 9, 3];

function log(msg: string) {
  console.log(`[decexam] ${msg}`);
}

async function main() {
  log("airdropping to authority, 3 multi-sig signers, and 1 candidate...");
  const authority = Keypair.generate();
  const signers = [Keypair.generate(), Keypair.generate(), Keypair.generate()];
  const candidate = Keypair.generate();
  await Promise.all(
    [authority, ...signers, candidate].map((kp) => airdrop(kp))
  );

  const authorityProgram = programAs(authority);
  const testId = new anchor.BN(Date.now());
  const testSession = testSessionPda(authority.publicKey, testId);

  const salt = Keypair.generate().secretKey.slice(0, 32);
  const answerKeyHash = sha256(Buffer.from(ANSWER_KEY), Buffer.from(salt));
  const startTime = (await chainTime()) + 2;

  log(`initializing test session ${testSession.toBase58()}...`);
  await authorityProgram.methods
    .initializeTestSession(
      testId,
      signers.map((s) => s.publicKey),
      THRESHOLD,
      new anchor.BN(startTime),
      QUESTION_COUNT,
      new anchor.BN(REVEAL_WINDOW_SECONDS),
      Array.from({ length: 32 }, (_, i) => i), // questions_root (placeholder)
      Array.from(answerKeyHash)
    )
    .accounts({
      authority: authority.publicKey,
    })
    .rpc();

  log(`collecting ${THRESHOLD} of ${signers.length} multi-sig approvals...`);
  for (const signer of signers.slice(0, THRESHOLD)) {
    const signerProgram = programAs(signer);
    await signerProgram.methods
      .approveUnlock()
      .accounts({ signer: signer.publicKey, testSession })
      .rpc();
    log(`  approved by ${signer.publicKey.toBase58()}`);
  }

  log("waiting for scheduled start_time...");
  const remaining = startTime - (await chainTime());
  if (remaining > 0) await sleep((remaining + 1) * 1000);

  log("unlocking session (permissionless)...");
  await authorityProgram.methods
    .unlockSession()
    .accounts({ testSession })
    .rpc();

  const candidateProgram = programAs(candidate);
  const submission = submissionPda(testSession, candidate.publicKey);

  for (let i = 0; i < QUESTION_COUNT; i++) {
    const questionIndex = i + 1;
    log(`releasing question ${questionIndex}/${QUESTION_COUNT}...`);
    await authorityProgram.methods
      .releaseQuestion()
      .accounts({ testSession })
      .rpc();

    const answer = CANDIDATE_ANSWERS[i];
    log(`  candidate submits answer=${answer} for question ${questionIndex}`);
    await candidateProgram.methods
      .submitAnswer(questionIndex, answer)
      .accounts({
        candidate: candidate.publicKey,
        testSession,
      })
      .rpc();
    // release_question has no minimum wait -- the authority can advance
    // immediately once the candidate has answered, and the loop does.
  }

  log(`waiting ${REVEAL_WINDOW_SECONDS}s for the final question's reveal window to elapse (end_test still requires it)...`);
  await sleep((REVEAL_WINDOW_SECONDS + 1) * 1000);

  log("ending test...");
  await authorityProgram.methods
    .endTest()
    .accounts({ testSession })
    .rpc();

  log("revealing answer key (verified on-chain against the committed hash)...");
  await authorityProgram.methods
    .revealAnswerKey(Buffer.from(ANSWER_KEY), Array.from(salt))
    .accounts({ testSession })
    .rpc();

  log("scoring submission...");
  await authorityProgram.methods
    .scoreSubmission()
    .accounts({ submission })
    .rpc();

  const finalSubmission = await authorityProgram.account.candidateSubmission.fetch(
    submission
  );
  const finalSession = await authorityProgram.account.testSession.fetch(
    testSession
  );

  log("done.");
  console.log({
    status: finalSession.status,
    candidateAnswers: finalSubmission.answers,
    revealedAnswerKey: finalSession.revealedAnswerKey,
    score: `${finalSubmission.score} / ${QUESTION_COUNT}`,
  });
}

main().catch((err) => {
  console.error(`[decexam] failed: ${describeError(err)}`);
  process.exit(1);
});
