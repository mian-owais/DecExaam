/**
 * Drives a complete v2 exam on devnet through the SAME instruction
 * builders the dashboard uses (src/v2Instructions.ts), and checks the
 * outcome rather than just that each transaction confirmed.
 *
 * Create -> register with exam codes -> approve + unlock -> students answer
 * and one locks -> end + approve reveal + reveal (one transaction) -> open
 * results -> score -> publish.
 *
 * Why this exists next to the Rust tests: those prove the *program* is
 * right. They say nothing about whether the account shapes the browser
 * sends are accepted -- and v2's are fussy (self-referential seeds Anchor's
 * resolver gives up on, event-CPI accounts, `payer` distinct from
 * `authority`, relation-resolved signers). A green run here is the evidence
 * that the finalize flow on the dashboard will not fail on an account.
 *
 *     npm run verify:v2-lifecycle
 *
 * Costs a few hundredths of a SOL of devnet funds and about a minute.
 */
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { loadLocalEnv, withRetry } from "./_env.js";
import { generateExamCode } from "../src/examCode";
import { deriveStudentKeypair } from "../src/studentKeypair";
import { answerKeyBytes, answerKeyCommitmentV2 } from "../src/answerKey";
import { studentFundLamportsFor } from "../src/fundingConfig";
import { assembleResultTree, fetchResultLeafEvents, proofForRoll, verifyResultProof } from "../src/resultLeaves";
import { lookupV2Certificate } from "../src/v2Certificates";
import {
  accumulatorCount,
  approveRevealV2,
  approveUnlockV2,
  endTestV2,
  listSubmissionsV2,
  openResultsV2,
  publishResultsV2,
  resultsPdaOf,
  revealAnswerKeyV2,
  revealContentKeyV2,
  rosterPdaOf,
  scoreSubmissionV2,
  submissionV2PdaOf,
  unlockSessionV2,
} from "../src/v2Instructions";

loadLocalEnv();

const require = createRequire(import.meta.url);
const anchor = require("@coral-xyz/anchor");
const idl = require("../src/idl/decexam.json");

const RPC = process.env.VERIFY_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(RPC, "confirmed");
const authority = Keypair.fromSecretKey(
  new Uint8Array(JSON.parse(readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf8")))
);
const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(authority), { commitment: "confirmed" });
const program = new anchor.Program(idl, provider);

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
}

/**
 * Builds and sends instructions as one transaction, retrying the whole
 * thing past a transient RPC failure.
 *
 * Takes a THUNK, not instructions. The builders are promises that start
 * running the moment they are called, so handing over already-created ones
 * means a transient failure while building rejects a promise that can
 * never be retried -- which is how the second run died: `other side
 * closed` on a dropped connection, outside the retry. Building inside the
 * retried closure makes a retry actually re-do the work.
 */
async function send(label: string, build: () => Promise<unknown>[], signers: Keypair[] = []) {
  return withRetry(label, async () => {
    const resolved = await Promise.all(build() as Promise<never>[]);
    const tx = new Transaction().add(...(resolved as never[]));
    return provider.sendAndConfirm(tx, signers);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Retries a read past a transient RPC failure. The cluster link here is
 * slow and variable (measured: connects ranging 2.6s-8.1s against a 10s
 * default), and this script makes dozens of calls, so an unwrapped read is
 * a coin-flip on the whole run -- which is exactly how the first attempt
 * died, on a read, after creating and registering everything successfully.
 */
const rd = <T>(label: string, fn: () => Promise<T>) => withRetry(label, fn);

/** A program handle whose wallet is the given student, for transactions a student would sign. */
const programAs = (kp: Keypair) =>
  new anchor.Program(idl, new anchor.AnchorProvider(conn, new anchor.Wallet(kp), { commitment: "confirmed" }));

const QC = 3;
/**
 * Long enough for the whole setup (create, two registrations, approve,
 * unlock, answers) to finish INSIDE the window.
 *
 * The first version used 25s and failed with `ExamWindowClosed` from the
 * program itself: over a link where each confirmed transaction takes
 * several seconds, setup alone outran it, and students were answering a
 * paper that had already closed. The program was right and the test was
 * wrong -- the window is enforced on-chain, which is rather the point.
 * The price is waiting out the remainder before the end phase.
 */
const WINDOW_SECONDS = 240;
const salt = Buffer.alloc(32, 9);
const contentKey = Buffer.alloc(32, 4);
// Q1 option 0, Q2 true, Q3 option 2.
const keyEntries = [
  { type: "mcq", correctOptionIndex: 0 },
  { type: "trueFalse", correct: true },
  { type: "mcq", correctOptionIndex: 2 },
] as const;
const key = answerKeyBytes([...keyEntries]);

const testId = new anchor.BN(Date.now() % 1_000_000);
const session = PublicKey.findProgramAddressSync(
  [Buffer.from("session2"), authority.publicKey.toBuffer(), testId.toArrayLike(Buffer, "le", 8)],
  program.programId
)[0];

console.log(`session ${session.toBase58()}\n`);

// Chain time, not local: unlock and end are compared against the cluster clock.
const chainTime = async () =>
  (await rd("clock", async () => conn.getBlockTime(await conn.getSlot()))) ?? Math.floor(Date.now() / 1000);
const chainNow = await chainTime();

/* ---- 1. create ---- */
console.log("1. create");
// Computed outside the retry closure: it is an `await`, and the closure is
// a plain arrow function.
const commitment = Array.from(await answerKeyCommitmentV2(key, salt));
await withRetry("init", () =>
  program.methods
    .initializeTestSessionV2(
      testId, "v2 lifecycle", [authority.publicKey], 1, 1,
      new anchor.BN(chainNow - 5), QC, new anchor.BN(WINDOW_SECONDS), 86_400,
      Array(32).fill(1), "store://lifecycle",
      Array.from(createHash("sha256").update(contentKey).digest()),
      commitment
    )
    .accounts({
      authority: authority.publicKey, payer: authority.publicKey,
      testSession: session, systemProgram: SystemProgram.programId,
    })
    .rpc()
);
check("session created", true);

/* ---- 2. register two students, each with their own code ---- */
console.log("2. register");
const fund = studentFundLamportsFor({ questionCount: QC, durationSeconds: WINDOW_SECONDS });
const students: { roll: number; code: string; kp: Keypair }[] = [];
for (const roll of [1, 2]) {
  const code = generateExamCode();
  const kp = await deriveStudentKeypair(session, roll, code);
  students.push({ roll, code, kp });
  await withRetry(`register ${roll}`, () =>
    program.methods
      .registerStudentV2(roll, `Student ${roll}`, new anchor.BN(fund))
      .accountsPartial({
        authority: authority.publicKey, payer: authority.publicKey, testSession: session,
        registration: rosterPdaOf(program, session, roll),
        submission: submissionV2PdaOf(program, session, kp.publicKey),
        candidate: kp.publicKey, systemProgram: SystemProgram.programId,
      })
      .rpc()
  );
}
check("2 students registered", true, `funded ${fund} lamports each`);

const found = await rd("list", () => listSubmissionsV2(conn, session, program.programId));
check("listSubmissionsV2 finds both, by roll, with no keypair derivation", found.length === 2 && found[0].rollNumber === 1 && found[1].rollNumber === 2);
check("each submission's candidate matches the code-derived wallet",
  found.every((f) => students.find((s) => s.roll === f.rollNumber)!.kp.publicKey.equals(f.candidate)));

/* ---- 3. approve + unlock (+ reveal the paper key, as handleUnlock does) ---- */
console.log("3. unlock");
await send("approve", () => [approveUnlockV2(program, session, authority.publicKey)]);
await send("unlock+key", () => [
  unlockSessionV2(program, session),
  revealContentKeyV2(program, session, authority.publicKey, contentKey),
]);
const unlocked = await rd("fetch", () => program.account.testSessionV2.fetch(session));
check("unlocked and content key revealed in one transaction", unlocked.isUnlocked && unlocked.contentKeyRevealed);

/* ---- 4. students answer ---- */
console.log("4. answers");
// Student 1: all correct. Student 2: Q1 right, Q2 wrong, Q3 left blank.
// Locks student 1 to prove a locked paper is still scored.
const s1 = programAs(students[0].kp);
await withRetry("s1 answers", () =>
  s1.methods
    .submitAnswersV2([
      { questionIndex: 0, answer: 0 }, { questionIndex: 1, answer: 1 }, { questionIndex: 2, answer: 2 },
    ])
    .accounts({ candidate: students[0].kp.publicKey, testSession: session })
    .rpc()
);
await withRetry("s1 lock", () =>
  s1.methods.submitTestV2().accounts({ candidate: students[0].kp.publicKey, testSession: session }).rpc()
);
const s2 = programAs(students[1].kp);
await withRetry("s2 answers", () =>
  s2.methods
    .submitAnswersV2([{ questionIndex: 0, answer: 0 }, { questionIndex: 1, answer: 0 }])
    .accounts({ candidate: students[1].kp.publicKey, testSession: session })
    .rpc()
);
check("students submitted through the same accounts the UI sends", true);

/* ---- 5. wait for the window, then end + approve + reveal in ONE transaction ---- */
console.log("5. end and reveal");
const endsAt = chainNow - 5 + WINDOW_SECONDS;
for (;;) {
  const t = await chainTime();
  if (t > endsAt) break;
  await sleep(2000);
}
await send("end+approve+reveal", () => [
  endTestV2(program, session),
  approveRevealV2(program, session, authority.publicKey),
  revealAnswerKeyV2(program, session, authority.publicKey, key, salt),
]);
const revealed = await rd("fetch", () => program.account.testSessionV2.fetch(session));
check("ended, approved and revealed in one transaction", revealed.keyRevealed);

/* ---- 6. results: open (own tx) -> score -> publish ---- */
console.log("6. results");
await send("open", () => [openResultsV2(program, session, authority.publicKey)]);
check("accumulator opened", (await rd("count", () => accumulatorCount(conn, program, session))) === 0);

const rows = await rd("list", () => listSubmissionsV2(conn, session, program.programId));
await send("score", () => rows.map((r) => scoreSubmissionV2(program, session, r.pubkey, r.rollNumber)));
check("both scored into the accumulator", (await rd("count", () => accumulatorCount(conn, program, session))) === 2);

await send("publish", () => [publishResultsV2(program, session, authority.publicKey)]);

/* ---- 7. outcomes, not just confirmations ---- */
console.log("7. outcomes");
const done = await rd("fetch", () => program.account.testSessionV2.fetch(session));
const isZero = (a: number[]) => a.every((b) => b === 0);
check("results root published and non-zero", !isZero(done.resultsRoot));
check("published_at set", done.resultsPublishedAt.toNumber() > 0);
check("results_count matches submissions_count", done.resultsCount === done.submissionsCount && done.resultsCount === 2);
check(
  "accumulator closed after publish",
  (await rd("acct", () => conn.getAccountInfo(resultsPdaOf(program, session)))) === null
);

const final = await rd("list", () => listSubmissionsV2(conn, session, program.programId));
check("student 1 scored 3/3", final[0].score === 3 && final[0].scored);
check("student 2 scored 1/3 (one right, one wrong, one blank)", final[1].score === 1 && final[1].scored);

/* ---- 8. the result is provable from history alone ---- */
// The submissions are still open here, but a result must stay provable
// after anyone closes them. So rebuild it from the events and check it
// against the root the program published -- the same path a certificate
// takes once the accounts are gone.
console.log("8. provable from history");
const events = await rd("events", () => fetchResultLeafEvents(conn, program.programId, session));
const tree = assembleResultTree(events, done.resultsCount, new Uint8Array(done.resultsRoot));
check("recovered leaves hash to the published root", tree.count === 2);
for (const roll of [1, 2]) {
  const proof = proofForRoll(tree, roll);
  check(`roll ${roll}: proof verifies`, !!proof && verifyResultProof(proof, new Uint8Array(done.resultsRoot)));
}
const cert = await rd("cert", () => lookupV2Certificate(conn, program.programId, session, 1));
check("student 1's certificate resolves from the proof", cert.kind === "ok" && cert.score === 3 && cert.name === "Student 1");
const none = await rd("cert", () => lookupV2Certificate(conn, program.programId, session, 77));
check("an unknown roll has no certificate", none.kind === "no-such-roll");

console.log(failures === 0 ? "\nPASS: the v2 lifecycle works end to end through the dashboard's builders." : `\nFAIL: ${failures} check(s).`);
process.exit(failures === 0 ? 0 : 1);
