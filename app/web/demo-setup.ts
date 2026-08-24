import { createRequire } from "module";
const require = createRequire(import.meta.url);
const { BN, Wallet, AnchorProvider, Program } = require("@coral-xyz/anchor");
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import fs from "fs";
import crypto from "crypto";
import idl from "./src/idl/decexam.json";

const PROGRAM_ID = new PublicKey((idl as any).address);
const connection = new Connection("https://api.devnet.solana.com", "confirmed");

function loadKeypair(path: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path, "utf-8"))));
}
function sha256(...parts: Uint8Array[]): Uint8Array {
  const h = crypto.createHash("sha256");
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
}
function u32le(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}
function u32le2(n: number): Uint8Array {
  return u32le(n);
}
function serializeAnswerKeyTable(table: Uint8Array[][]): Uint8Array {
  const parts: Uint8Array[] = [u32le(table.length)];
  for (const accepted of table) {
    parts.push(u32le(accepted.length));
    for (const v of accepted) parts.push(u32le(v.length), v);
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

async function main() {
  const authority = loadKeypair(process.env.HOME + "/.config/solana/id.json");
  const wallet = new Wallet(authority);
  const provider = new AnchorProvider(connection, wallet, { commitment: "confirmed" });
  const program = new Program(idl as any, provider);

  const testId = new BN(Date.now());
  const [testSession] = PublicKey.findProgramAddressSync(
    [Buffer.from("test_session"), authority.publicKey.toBuffer(), testId.toArrayLike(Buffer, "le", 8)],
    PROGRAM_ID
  );

  // 2 mcq questions -- answers: Q1=index 1 ("Mitochondria"), Q2=index 0 ("True").
  const table: Uint8Array[][] = [[new Uint8Array([1])], [new Uint8Array([0])]];
  const salt = crypto.randomBytes(32);
  const commitment = sha256(serializeAnswerKeyTable(table), salt);
  const contentKey = crypto.randomBytes(32);
  const contentKeyCommitment = sha256(contentKey);
  const questionsContentHash = sha256(Buffer.from("demo question paper"));

  const startTime = Math.floor(Date.now() / 1000);
  const durationSeconds = 240; // generous window for manual screenshot-taking

  console.log("--- initializeTestSession ---");
  await program.methods
    .initializeTestSession(
      testId,
      "Grade 10 Biology — Midterm",
      [authority.publicKey],
      1,
      new BN(startTime),
      2,
      new BN(durationSeconds),
      Array.from(questionsContentHash),
      "store://demo-guide-screenshot",
      Array.from(contentKeyCommitment),
      Array.from(commitment),
      1
    )
    .accounts({ authority: authority.publicKey })
    .rpc();
  console.log("session:", testSession.toBase58());

  console.log("--- registerStudent (also funds the student) ---");
  const rollNumber = 1;
  const cnicHash = sha256(Buffer.from("4210112345671"));
  const studentSeed = sha256(testSession.toBuffer(), Buffer.from(u32le2(rollNumber)));
  const studentPubkey = Keypair.fromSeed(studentSeed).publicKey;
  await program.methods
    .registerStudent(rollNumber, "Ayesha Khan", Array.from(cnicHash), new BN(12_500_000))
    .accounts({ authority: authority.publicKey, testSession, candidate: studentPubkey } as any)
    .rpc();
  console.log("registered: Ayesha Khan, roll 1, CNIC 42101-1234567-1, student pubkey:", studentPubkey.toBase58());

  console.log("--- approveUnlock + unlockSession + revealContentKey ---");
  await program.methods.approveUnlock().accounts({ signer: authority.publicKey, testSession } as any).rpc();
  await program.methods.unlockSession().accounts({ testSession } as any).rpc();
  await program.methods
    .revealContentKey(Array.from(contentKey))
    .accounts({ testSession } as any)
    .rpc();

  console.log("\n=== DEMO SESSION READY ===");
  console.log("session_pda:", testSession.toBase58());
  console.log("roll_number:", rollNumber);
  console.log("student_name: Ayesha Khan");
  console.log("student_cnic: 42101-1234567-1");
  console.log("duration_seconds:", durationSeconds, "(ends at", new Date((startTime + durationSeconds) * 1000).toISOString(), ")");

  fs.writeFileSync(
    "/tmp/claude-1000/-home-bilal-Desktop-Blockchain-DecExam/b8be21be-af82-42f4-9e83-952c48e3c77b/scratchpad/demo-session.json",
    JSON.stringify(
      {
        sessionPda: testSession.toBase58(),
        rollNumber,
        studentName: "Ayesha Khan",
        studentCnic: "42101-1234567-1",
        startTime,
        durationSeconds,
        table: table.map((t) => t.map((v) => Array.from(v))),
        salt: Array.from(salt),
      },
      null,
      2
    )
  );
}

main().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
