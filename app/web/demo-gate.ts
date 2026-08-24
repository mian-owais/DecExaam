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

  const table: Uint8Array[][] = [[new Uint8Array([1])], [new Uint8Array([0])]];
  const salt = crypto.randomBytes(32);
  const commitment = sha256(serializeAnswerKeyTable(table), salt);
  const contentKey = crypto.randomBytes(32);
  const contentKeyCommitment = sha256(contentKey);
  const questionsContentHash = sha256(Buffer.from("demo question paper"));
  const startTime = Math.floor(Date.now() / 1000);

  await program.methods
    .initializeTestSession(testId, "Grade 10 Biology — Midterm", [authority.publicKey], 1, new BN(startTime), 2, new BN(300), Array.from(questionsContentHash), "store://demo-guide-screenshot", Array.from(contentKeyCommitment), Array.from(commitment), 1)
    .accounts({ authority: authority.publicKey })
    .rpc();

  const rollNumber = 1;
  const cnicHash = sha256(Buffer.from("4210112345671"));
  const studentSeed = sha256(testSession.toBuffer(), Buffer.from(u32le(rollNumber)));
  const studentKeypair = Keypair.fromSeed(studentSeed);
  await program.methods
    .registerStudent(rollNumber, "Ayesha Khan", Array.from(cnicHash), new BN(12_500_000))
    .accounts({ authority: authority.publicKey, testSession, candidate: studentKeypair.publicKey } as any)
    .rpc();

  await program.methods.approveUnlock().accounts({ signer: authority.publicKey, testSession } as any).rpc();
  await program.methods.unlockSession().accounts({ testSession } as any).rpc();
  await program.methods.revealContentKey(Array.from(contentKey)).accounts({ testSession } as any).rpc();

  console.log("gate-only session:", testSession.toBase58());
}

main().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
