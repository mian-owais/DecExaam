import { createRequire } from "module";
const require = createRequire(import.meta.url);
const { BN, Wallet, AnchorProvider, Program } = require("@coral-xyz/anchor");
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import fs from "fs";
import crypto from "crypto";
import idl from "./src/idl/decexam.json";

const PROGRAM_ID = new PublicKey((idl as any).address);
const connection = new Connection("https://api.devnet.solana.com", "confirmed");
const OUT = "/tmp/claude-1000/-home-bilal-Desktop-Blockchain-DecExam/b8be21be-af82-42f4-9e83-952c48e3c77b/scratchpad";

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

async function main() {
  const demo = JSON.parse(fs.readFileSync(`${OUT}/demo-session.json`, "utf-8"));
  const testSession = new PublicKey(demo.sessionPda);
  const authority = loadKeypair(process.env.HOME + "/.config/solana/id.json");
  const wallet = new Wallet(authority);
  const provider = new AnchorProvider(connection, wallet, { commitment: "confirmed" });
  const program = new Program(idl as any, provider);

  const studentSeed = sha256(testSession.toBuffer(), Buffer.from(u32le(demo.rollNumber)));
  const studentKeypair = Keypair.fromSeed(studentSeed);
  const studentWallet = new Wallet(studentKeypair);
  const studentProvider = new AnchorProvider(connection, studentWallet, { commitment: "confirmed" });
  const studentProgram = new Program(idl as any, studentProvider);

  console.log("--- endTest ---");
  await program.methods.endTest().accounts({ testSession } as any).rpc();

  console.log("--- approveReveal + revealAnswerKey ---");
  await program.methods.approveReveal().accounts({ signer: authority.publicKey, testSession } as any).rpc();
  const table = demo.table.map((entry: number[][]) => ({ accepted: entry.map((v) => Buffer.from(v)) }));
  const salt = Buffer.from(demo.salt);
  await program.methods.revealAnswerKey(0, table, Array.from(salt)).accounts({ testSession, authority: authority.publicKey } as any).rpc();

  console.log("--- scoreSubmission + issueCertificate ---");
  const [submissionPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("submission"), testSession.toBuffer(), studentKeypair.publicKey.toBuffer()],
    PROGRAM_ID
  );
  const [certificatePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("certificate"), testSession.toBuffer(), studentKeypair.publicKey.toBuffer()],
    PROGRAM_ID
  );
  await program.methods.scoreSubmission().accountsPartial({ testSession, submission: submissionPda } as any).rpc();
  await program.methods.issueCertificate().accountsPartial({ testSession, submission: submissionPda, certificate: certificatePda, authority: authority.publicKey } as any).rpc();

  const cert: any = await (program.account as any).certificate.fetch(certificatePda);
  console.log("\n=== FINALIZED === score:", cert.score, "/", cert.questionCount);
}

main().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
