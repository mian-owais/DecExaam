/**
 * What students actually spent on a real exam, read off the chain.
 *
 * Run before lowering the student funding ceiling (fundingConfig.ts's
 * STUDENT_FUND_LAMPORTS_MAX). The arithmetic says the real need is small,
 * but fundingConfig.ts refuses to act on arithmetic, and it is right to:
 * an underfunded fee payer is not rejected, its transaction is accepted and
 * then silently never processed, and there is no production top-up to
 * recover with. So any cut is gated on what real exams measured, which is
 * what this prints.
 *
 * Deliberately a local script, not an API route: app/web/api/ is at
 * exactly 12 functions on Vercel Hobby, and this needs none of them. It
 * is read-only.
 *
 *   npx tsx scripts/auditStudentSpend.ts <sessionPda> \
 *     [--rpc https://api.devnet.solana.com] [--questions 120] [--duration 7200]
 *
 * The students are read off the session's submission accounts, which record
 * each candidate's address -- there is nothing to derive, and no exam code
 * is needed.
 */

import { Connection, PublicKey, type ConfirmedSignatureInfo } from "@solana/web3.js";
import {
  evaluateFundingGate,
  formatGateResult,
  summarizeStudent,
  type StudentSpend,
  type StudentTransaction,
} from "../src/fundingAudit";
import { feePayerFloorLamports, studentFundingLamports } from "../src/rentEstimate";
import { listSubmissionsV2 } from "../src/v2Instructions";

const PROGRAM_ID = new PublicKey("DExzNgkZctaxHEcCFL1haLD6QLR46pic38Uq3nwpcGJc");

const NONCE_PROGRAM = "11111111111111111111111111111111";
/** `SystemProgram.nonceInitialize`'s discriminant in the instruction data. */
const NONCE_INIT_DISCRIMINANT = 6;

type Args = {
  sessionPda: string;
  rpc: string;
  questions: number;
  duration: number;
};

function parseArgs(argv: string[]): Args {
  const positional = argv.filter((a, i) => !a.startsWith("--") && !argv[i - 1]?.startsWith("--"));
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };

  const sessionPda = positional[0];
  if (!sessionPda) throw new Error("usage: auditStudentSpend.ts <sessionPda>");

  return {
    sessionPda,
    rpc: flag("rpc") ?? "https://api.devnet.solana.com",
    questions: Number(flag("questions") ?? 120),
    duration: Number(flag("duration") ?? 7200),
  };
}

/**
 * The sweep is the student's balance going out to somebody else at the
 * end (studentIdentity.ts's `sweepUnusedFunds`). Counting it as spend would read the entire
 * funded balance as consumed, which is the opposite of true.
 */
function looksLikeSweep(postBalance: number, preBalance: number): boolean {
  return postBalance === 0 && preBalance > 0;
}

async function auditStudent(
  connection: Connection,
  address: PublicKey,
  rollNumber: number
): Promise<StudentSpend> {

  const signatures: ConfirmedSignatureInfo[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await connection.getSignaturesForAddress(address, { before, limit: 1000 });
    signatures.push(...page);
    if (page.length < 1000) break;
    before = page[page.length - 1].signature;
  }

  // getSignaturesForAddress returns newest first; the drawdown reads more
  // naturally in chain order.
  signatures.reverse();

  const transactions: StudentTransaction[] = [];
  for (const info of signatures) {
    const parsed = await connection.getParsedTransaction(info.signature, {
      maxSupportedTransactionVersion: 0,
    });
    if (!parsed?.meta) continue;

    const keys = parsed.transaction.message.accountKeys.map((k) => k.pubkey.toBase58());
    const index = keys.indexOf(address.toBase58());
    if (index < 0) continue;

    const preBalance = parsed.meta.preBalances[index] ?? 0;
    const postBalance = parsed.meta.postBalances[index] ?? 0;

    const createdNonceAccount = parsed.transaction.message.instructions.some((ix) => {
      if (ix.programId.toBase58() !== NONCE_PROGRAM) return false;
      if ("parsed" in ix) return ix.parsed?.type === "initializeNonce";
      const data = "data" in ix ? ix.data : undefined;
      return typeof data === "string" && data.length > 0 && data.charCodeAt(0) === NONCE_INIT_DISCRIMINANT;
    });

    transactions.push({
      signature: info.signature,
      preBalance,
      postBalance,
      isSweep: looksLikeSweep(postBalance, preBalance),
      createdNonceAccount,
    });
  }

  return summarizeStudent(rollNumber, address.toBase58(), transactions);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const connection = new Connection(args.rpc, "confirmed");
  const sessionPda = new PublicKey(args.sessionPda);

  console.log(`session   : ${args.sessionPda}`);
  console.log(`rpc       : ${args.rpc}`);

  const rows = (await listSubmissionsV2(connection, sessionPda, PROGRAM_ID)).sort(
    (a, b) => a.rollNumber - b.rollNumber
  );
  console.log(`students  : ${rows.length}`);
  console.log("");

  const students: StudentSpend[] = [];
  for (const row of rows) {
    const spend = await auditStudent(connection, row.candidate, row.rollNumber);
    students.push(spend);
    if (spend.transactionCount === 0) continue;
    console.log(
      `roll ${String(row.rollNumber).padStart(4)} ${spend.address.slice(0, 8)}… ` +
        `${String(spend.transactionCount).padStart(3)} tx  ` +
        `peak ${(spend.peakDrawdownLamports / 1e9).toFixed(6)} SOL` +
        (spend.createdNonceAccount ? "   *** created a nonce account ***" : "")
    );
  }

  const active = students.filter((s) => s.transactionCount > 0);
  console.log("");
  console.log(`students with history: ${active.length} of ${students.length}`);

  // A student's wallet pays fees only -- the sponsor pre-creates their
  // submission at registration -- so the measured drawdown is directly
  // comparable to the fees-only proposal, with no rent to discount.
  const proposed = studentFundingLamports({ questionCount: args.questions, durationSeconds: args.duration });
  console.log("");
  console.log(`--- proposal (${args.questions} questions, ${args.duration}s) ---`);
  console.log(
    formatGateResult(
      evaluateFundingGate({
        students: active,
        proposedLamports: proposed.totalLamports,
        floorLamports: feePayerFloorLamports(),
        rentCreditLamports: 0,
      })
    )
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
