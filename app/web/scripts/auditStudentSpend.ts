/**
 * What students actually spent on a real exam, read off the chain.
 *
 * Run before lowering STUDENT_FUND_LAMPORTS from its flat 0.06 SOL. That
 * number ties up 6 SOL per 100 students, and the arithmetic says the real
 * need is nearer 0.003 -- but fundingConfig.ts refuses to act on
 * arithmetic, and it is right to: an underfunded fee payer is not
 * rejected, its transaction is accepted and then silently never
 * processed, and there is no production top-up to recover with. So the
 * cut is gated on what real exams measured, which is what this prints.
 *
 * Deliberately a local script, not an API route: app/web/api/ is at
 * exactly 12 functions on Vercel Hobby, and this needs none of them. It
 * is read-only -- no keypair it derives is ever used to sign.
 *
 *   npx tsx scripts/auditStudentSpend.ts <sessionPda> \
 *     --rolls 1-40 [--rpc https://api.devnet.solana.com] [--questions 120] [--duration 7200]
 *
 * Roll numbers are given rather than discovered: reading the roster needs
 * the Anchor client, which reaches rpcConfig.ts and only runs inside
 * Vite. The creator knows their own range, and a roll that was never
 * registered simply shows no history.
 */

import { Connection, PublicKey, type ConfirmedSignatureInfo } from "@solana/web3.js";
import { deriveStudentKeypair } from "../src/studentKeypair";
import {
  evaluateFundingGate,
  formatGateResult,
  summarizeStudent,
  type StudentSpend,
  type StudentTransaction,
} from "../src/fundingAudit";
import {
  candidateSubmissionSizeV1,
  currentRentParams,
  feePayerFloorLamports,
  studentFundingLamports,
} from "../src/rentEstimate";

const NONCE_PROGRAM = "11111111111111111111111111111111";
/** `SystemProgram.nonceInitialize`'s discriminant in the instruction data. */
const NONCE_INIT_DISCRIMINANT = 6;

type Args = {
  sessionPda: string;
  rolls: number[];
  rpc: string;
  questions: number;
  duration: number;
};

function parseArgs(argv: string[]): Args {
  const positional = argv.filter((a) => !a.startsWith("--"));
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };

  const sessionPda = positional[0];
  if (!sessionPda) throw new Error("usage: auditStudentSpend.ts <sessionPda> --rolls 1-40");

  const rollSpec = flag("rolls");
  if (!rollSpec) throw new Error("--rolls is required, e.g. --rolls 1-40 or --rolls 1,2,5");

  const rolls: number[] = [];
  for (const part of rollSpec.split(",")) {
    const range = part.match(/^(\d+)-(\d+)$/);
    if (range) {
      for (let r = Number(range[1]); r <= Number(range[2]); r += 1) rolls.push(r);
    } else {
      rolls.push(Number(part));
    }
  }

  return {
    sessionPda,
    rolls,
    rpc: flag("rpc") ?? "https://api.devnet.solana.com",
    questions: Number(flag("questions") ?? 120),
    duration: Number(flag("duration") ?? 7200),
  };
}

/**
 * The sweep is the student's balance going out to somebody else at the
 * end (studentIdentity.ts's `sweepUnusedFunds`, or the creator's
 * `reclaimNoShowFunds`). Counting it as spend would read the entire
 * funded balance as consumed, which is the opposite of true.
 */
function looksLikeSweep(postBalance: number, preBalance: number): boolean {
  return postBalance === 0 && preBalance > 0;
}

async function auditStudent(
  connection: Connection,
  sessionPda: PublicKey,
  rollNumber: number
): Promise<StudentSpend> {
  const keypair = await deriveStudentKeypair(sessionPda, rollNumber);
  const address = keypair.publicKey;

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
  console.log(`rolls     : ${args.rolls.length} (${args.rolls[0]}..${args.rolls[args.rolls.length - 1]})`);
  console.log("");

  const students: StudentSpend[] = [];
  for (const roll of args.rolls) {
    const spend = await auditStudent(connection, sessionPda, roll);
    students.push(spend);
    if (spend.transactionCount === 0) continue;
    console.log(
      `roll ${String(roll).padStart(4)} ${spend.address.slice(0, 8)}… ` +
        `${String(spend.transactionCount).padStart(3)} tx  ` +
        `peak ${(spend.peakDrawdownLamports / 1e9).toFixed(6)} SOL` +
        (spend.createdNonceAccount ? "   *** created a nonce account ***" : "")
    );
  }

  const active = students.filter((s) => s.transactionCount > 0);
  console.log("");
  console.log(`students with history: ${active.length} of ${students.length}`);

  // Everything on record ran on v1, where the student's own wallet paid
  // for its CandidateSubmission. A v2 wallet never does -- the sponsor
  // pre-creates it at registration -- so the v2 gate discounts that rent
  // from the measured drawdown, or it would be comparing a fees-only
  // proposal against a rent-inclusive spend.
  const { lamportsPerByte, accountOverhead } = currentRentParams();
  const v1SubmissionRent =
    (candidateSubmissionSizeV1(args.questions, 1) + accountOverhead) * lamportsPerByte;

  for (const layoutVersion of [1, 2] as const) {
    const proposed = studentFundingLamports({
      layoutVersion,
      questionCount: args.questions,
      durationSeconds: args.duration,
    });
    const rentCreditLamports = layoutVersion === 2 ? v1SubmissionRent : 0;
    console.log("");
    console.log(`--- v${layoutVersion} proposal (${args.questions} questions, ${args.duration}s) ---`);
    if (rentCreditLamports > 0) {
      console.log(
        `discounting ${(rentCreditLamports / 1e9).toFixed(6)} SOL of v1 submission rent ` +
          `that a v2 student never pays`
      );
    }
    console.log(
      formatGateResult(
        evaluateFundingGate({
          students: active,
          proposedLamports: proposed.totalLamports,
          floorLamports: feePayerFloorLamports(),
          rentCreditLamports,
        })
      )
    );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
