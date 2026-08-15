import * as anchor from "@coral-xyz/anchor";
const BN = anchor.default.BN;
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { readFileSync } from "fs";

const RPC = "http://127.0.0.1:8899";
const connection = new Connection(RPC, "confirmed");
const idl = JSON.parse(readFileSync("/home/bilal/Desktop/Blockchain/DecExam/decexam/target/idl/decexam.json"));
const PROGRAM_ID = new PublicKey(idl.address);

async function airdrop(pubkey, sol = 2) {
  const sig = await connection.requestAirdrop(pubkey, sol * LAMPORTS_PER_SOL);
  const latest = await connection.getLatestBlockhash();
  await connection.confirmTransaction({ signature: sig, ...latest });
}

function programFor(kp) {
  const wallet = new anchor.Wallet(kp);
  const provider = new anchor.AnchorProvider(connection, wallet, { commitment: "confirmed" });
  return new anchor.Program(idl, provider);
}

function sessionPdaFor(authority, testId) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("test_session"), authority.toBuffer(), testId.toArrayLike(Buffer, "le", 8)],
    PROGRAM_ID
  )[0];
}

async function main() {
  const authority = Keypair.generate();
  await airdrop(authority.publicKey);
  const program = programFor(authority);

  const testId = new BN(Date.now());
  const sessionPda = sessionPdaFor(authority.publicKey, testId);
  const zero32 = new Array(32).fill(0);
  const NAME = "Grade 10 Midterm -- Physics";

  console.log("1. creating named session...");
  await program.methods
    .initializeTestSession(testId, NAME, [authority.publicKey], 1, new BN(Math.floor(Date.now() / 1000) + 3600), 1, new BN(3600), zero32, "mock://q", zero32)
    .accounts({ testSession: sessionPda, authority: authority.publicKey })
    .rpc();

  const session = await program.account.testSession.fetch(sessionPda);
  console.log("   fetched name:", JSON.stringify(session.name));
  if (session.name !== NAME) throw new Error(`name mismatch: got ${JSON.stringify(session.name)}`);

  console.log("2. listing all program accounts including the pre-migration leftover, decoding defensively...");
  // Mirrors listTestSessions() in solana.ts
  const coder = program.coder.accounts;
  const filter = coder.memcmp("testSession");
  const resp = await connection.getProgramAccounts(PROGRAM_ID, {
    filters: filter?.offset !== undefined && filter?.bytes !== undefined ? [{ memcmp: filter }] : [],
  });
  let decoded = 0, skipped = 0;
  for (const { data } of resp.map((r) => r.account)) {
    try {
      coder.decode("testSession", data);
      decoded++;
    } catch {
      skipped++;
    }
  }
  console.log(`   decoded ${decoded}, skipped ${skipped} (expect skipped >= 1 for the old-schema leftover)`);
  if (decoded === 0) throw new Error("expected at least our fresh session to decode");

  console.log("\nALL CHECKS PASSED");
}

main().catch((err) => { console.error("FAILED:", err); process.exit(1); });
