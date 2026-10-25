/**
 * End-to-end proof on devnet that the exam code actually closes the
 * impersonation and fund-theft findings.
 *
 * Registers a real v2 student with a real code, then asserts the two
 * things the whole design rests on:
 *
 *  1. The **right** code derives the wallet that was registered -- so a
 *     student can sit their exam.
 *  2. Knowing only the session and roll number, which are both public and
 *     enumerable from the roster, derives **nothing usable** -- so the
 *     original attack no longer works.
 *
 * Point 2 is the finding restated as an executable check. It is run
 * against the deployed program rather than a mock, because what matters is
 * whether the chain accepts the attacker's identity, not whether our own
 * code thinks it should.
 *
 *     npx tsx scripts/verifyExamCodeFlow.ts
 */
import { createRequire } from "node:module";
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { generateExamCode, formatExamCode } from "../src/examCode";
import { deriveStudentKeypair } from "../src/studentKeypair";
import { attackerKeypair } from "./_attacker.js";
import { answerKeyBytes, answerKeyCommitmentV2 } from "../src/answerKey";
import { studentFundLamportsFor } from "../src/fundingConfig";

import { loadLocalEnv } from "./_env.js";

// Raises the HTTP connect timeout and forces IPv4 -- see _env.ts for why
// this link needs it.
loadLocalEnv();

const require = createRequire(import.meta.url);
const anchor = require("@coral-xyz/anchor");
const idl = require("../src/idl/decexam.json");

const conn = new Connection("https://api.devnet.solana.com", "confirmed");
const authority = Keypair.fromSecretKey(
  new Uint8Array(JSON.parse(readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf8")))
);
const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(authority), {
  commitment: "confirmed",
});
const program = new anchor.Program(idl, provider);
const PROGRAM_ID = new PublicKey(idl.address);

const pda = (seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];

/**
 * Retries a read past a transient RPC failure.
 *
 * The public devnet endpoint drops requests under load, and a `fetch
 * failed` must not be read as "this account does not exist" -- that is the
 * difference between this script reporting a pass and reporting that the
 * original attack still works.
 */
async function accountExists(key: PublicKey): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return (await conn.getAccountInfo(key)) !== null;
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  return false;
}

async function balanceOf(key: PublicKey): Promise<number> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await conn.getBalance(key);
    } catch (err) {
      if (attempt === 3) throw err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  return 0;
}
const u32le = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

const QC = 3;
const ROLL = 1;
const salt = Buffer.alloc(32, 11);
const key = answerKeyBytes([
  { type: "mcq", correctOptionIndex: 0 },
  { type: "trueFalse", correct: true },
  { type: "mcq", correctOptionIndex: 2 },
]);

const testId = new anchor.BN(Date.now() % 1_000_000);
const session = pda([Buffer.from("session2"), authority.publicKey.toBuffer(), testId.toArrayLike(Buffer, "le", 8)]);
const now = Math.floor(Date.now() / 1000);

console.log(`session  ${session.toBase58()}`);

// A fresh code, exactly as the teacher's browser would generate it.
const code = generateExamCode();
const student = await deriveStudentKeypair(session, ROLL, code);
console.log(`code     ${formatExamCode(code)}`);
console.log(`student  ${student.publicKey.toBase58()}\n`);

const fundLamports = studentFundLamportsFor({
  questionCount: QC,
  durationSeconds: 3600,
});

await program.methods
  .initializeTestSessionV2(
    testId, "exam code flow", [authority.publicKey], 1, 1,
    new anchor.BN(now - 300), QC, new anchor.BN(3600), 86_400,
    Array(32).fill(2), "store://codeflow",
    Array.from(createHash("sha256").update(Buffer.alloc(32, 3)).digest()),
    Array.from(await answerKeyCommitmentV2(key, salt))
  )
  .accounts({
    authority: authority.publicKey, payer: authority.publicKey,
    testSession: session, systemProgram: SystemProgram.programId,
  })
  .rpc();
console.log(`1. v2 session created (funding ${fundLamports} lamports, cap 10,000,000)`);

await program.methods
  .registerStudentV2(ROLL, "Code Flow Student", new anchor.BN(fundLamports))
  .accountsPartial({
    authority: authority.publicKey,
    payer: authority.publicKey,
    testSession: session,
    registration: pda([Buffer.from("roster"), session.toBuffer(), u32le(ROLL)]),
    submission: pda([Buffer.from("submission2"), session.toBuffer(), student.publicKey.toBuffer()]),
    candidate: student.publicKey,
    systemProgram: SystemProgram.programId,
  })
  .rpc();
console.log("2. student registered against the code-derived wallet");

const subPda = (candidate: PublicKey) =>
  pda([Buffer.from("submission2"), session.toBuffer(), candidate.toBuffer()]);

// (1) The right code reaches the registered submission.
const mine = await accountExists(subPda(student.publicKey));
console.log(`3. right code       -> submission ${mine ? "FOUND" : "MISSING"}`);
if (!mine) { console.log("   FAIL: a student could not sit their own exam"); process.exit(1); }

// (2) The old attack: session + roll only, which is all public.
const attacker = attackerKeypair(session, ROLL);
const viaLegacy = await accountExists(subPda(attacker.publicKey));
console.log(`4. session+roll only -> submission ${viaLegacy ? "FOUND (!!)" : "not found"}`);
if (viaLegacy) { console.log("   FAIL: the original attack still works"); process.exit(1); }

// (3) A guessed code of the correct shape.
let guessedHit = 0;
for (let i = 0; i < 5; i++) {
  const guess = await deriveStudentKeypair(session, ROLL, generateExamCode());
  if (await accountExists(subPda(guess.publicKey))) guessedHit++;
}
console.log(`5. 5 guessed codes   -> ${guessedHit} submission(s) found`);
if (guessedHit > 0) { console.log("   FAIL: a guessed code reached a real submission"); process.exit(1); }

// (4) The student's funded wallet is only reachable with the code.
const funded = await balanceOf(student.publicKey);
const attackerBalance = await balanceOf(attacker.publicKey);
console.log(`6. balances          -> code-derived ${funded}, session+roll ${attackerBalance}`);
if (attackerBalance > 0) { console.log("   FAIL: the enumerable wallet holds funds"); process.exit(1); }

console.log("\nPASS: the right code sits the exam; session+roll alone reaches nothing.");
