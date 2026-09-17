import { Program } from "@coral-xyz/anchor";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  VersionedTransaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import type { Decexam } from "./idl/decexam";
import { airdrop, connection, programFor, PRIORITY_FLOOR_STUDENT, type SigningWallet } from "./solana";
import { IS_LOCALNET } from "./rpcConfig";
import { STUDENT_ALREADY_FUNDED_THRESHOLD } from "./fundingConfig";

/**
 * Students never touch a wallet extension. Their identity is a real,
 * account-bound keypair (see TestJoinConfirm.tsx/examKeyVault.ts and
 * RegisterStudents.tsx's printed-slip flow, not a value derived from
 * anything public), auto-funded, signing silently -- no popups.
 */
export class KeypairWallet implements SigningWallet {
  constructor(private readonly keypair: Keypair) {}

  get publicKey(): PublicKey {
    return this.keypair.publicKey;
  }

  async signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T> {
    if (tx instanceof VersionedTransaction) {
      tx.sign([this.keypair]);
    } else {
      tx.partialSign(this.keypair);
    }
    return tx;
  }

  async signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]> {
    return Promise.all(txs.map((tx) => this.signTransaction(tx)));
  }
}

/**
 * Dev-only convenience top-up via the local validator's own free, instant
 * faucet. Production has nothing equivalent to fall back to anymore: every
 * student is funded directly by their session's creator, atomically
 * alongside `registerStudent` (see RegisterStudents.tsx), so there's
 * nothing left for this to do outside local development. The shared
 * treasury/relay this used to fall back to (api/relay-fund/) has been
 * removed entirely now that self-registration doesn't exist and every
 * registration path funds the student directly -- a student who somehow
 * still arrives underfunded in production (e.g. a registration from before
 * this existed) will simply hit an on-chain insufficient-funds error the
 * next time they try to transact, rather than being silently topped up.
 */
export async function ensureStudentFunded(
  kp: Keypair,
  minLamports = STUDENT_ALREADY_FUNDED_THRESHOLD
): Promise<void> {
  // Localnet only, where the validator's faucet is free and instant.
  // This used to test `import.meta.env.DEV`, which was a stand-in for the
  // same thing back when an unconfigured build always meant surfpool --
  // now that a dev build points at devnet by default, that test would top
  // students up from the shared public faucet, which rate-limits.
  if (!IS_LOCALNET) return;
  const balance = await connection.getBalance(kp.publicKey);
  if (balance < minLamports) {
    await airdrop(kp.publicKey, 1);
  }
}

export function programForStudent(kp: Keypair): Program<Decexam> {
  // The lower student priority floor: these fees come out of the small
  // balance the creator funded this exam wallet with (STUDENT_FUND_LAMPORTS),
  // not the creator's main wallet, so the bid has to stay proportionate to
  // that budget.
  return programFor(new KeypairWallet(kp), PRIORITY_FLOOR_STUDENT);
}

/** The signing wallet backing `programForStudent`, for callers that need to batch (see `sendInBatches` in solana.ts). */
export function walletForStudent(kp: Keypair): SigningWallet {
  return new KeypairWallet(kp);
}

// Base fee for the sweep transaction itself -- reserved so the transfer
// amount never exceeds what's actually left to send.
const SWEEP_TX_FEE_LAMPORTS = 5000;

/**
 * Returns whatever's left of a student's auto-funded balance back to
 * `fundedBy` once they're done -- otherwise every leftover lamport (the
 * deliberate headroom in STUDENT_FUND_LAMPORTS, sized above the typical
 * case so a student doesn't need a mid-exam top-up) stays stranded forever
 * in a derived keypair nobody will ever sign with again.
 *
 * `fundedBy` should be the session's own `authority` -- the creator who
 * actually paid for this student at registration time (see
 * RegisterStudents.tsx), the only funding path that exists now.
 *
 * Best-effort by design: a local validator has no real funder to sweep
 * back to (direct airdrop instead, free SOL anyway), and any failure
 * here must never surface as a failure of the student's actual test
 * submission, which has already succeeded by the time this runs.
 */
export async function sweepUnusedFunds(kp: Keypair, fundedBy: PublicKey): Promise<void> {
  // Nothing worth sweeping on a local validator, where SOL is free.
  // Keyed off the cluster rather than `import.meta.env.DEV` for the same
  // reason as `ensureStudentFunded` above -- as a DEV check this skipped
  // the sweep for anyone running the dev server against devnet, stranding
  // the creator's funds in the student's exam wallet.
  if (IS_LOCALNET) return;
  try {
    const balance = await connection.getBalance(kp.publicKey);
    const sweepLamports = balance - SWEEP_TX_FEE_LAMPORTS;
    if (sweepLamports <= 0) return;
    const tx = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: fundedBy, lamports: sweepLamports })
    );
    await sendAndConfirmTransaction(connection, tx, [kp], { commitment: "confirmed" });
  } catch {
    // Best-effort cleanup -- swallow and move on.
  }
}

// A no-show's unused STUDENT_FUND_LAMPORTS can no longer be swept back by
// the creator the way it once was: that required deriving the student's
// keypair from nothing but the public session address and roll number,
// which is exactly the guessable-shared-secret weakness this identity
// model was rewritten to close (see rollNumber.ts's removed
// deriveStudentKeypair). A real, account-bound key is either sealed behind
// a passphrase only the student knows, or exists only on a physical slip
// only their teacher holds -- see ResultsPage.tsx's handleReclaim for the
// resulting, deliberately accepted tradeoff.
