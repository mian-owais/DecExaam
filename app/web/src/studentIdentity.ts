import { Program } from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import type { Decexam } from "./idl/decexam";
import { airdrop, connection, programFor, type SigningWallet } from "./solana";

/**
 * Students never touch a wallet extension. Their identity is a keypair
 * deterministically derived from their roll number (see `rollNumber.ts`),
 * auto-funded, signing silently -- no popups.
 *
 * Local dev keeps using the direct faucet airdrop (surfpool's local
 * validator approves these instantly, no rate limit worth worrying about).
 * A deployed build instead goes through a small relayer
 * (api/relay-fund/[pubkey].ts, only present once actually deployed) --
 * the public devnet airdrop faucet rate-limits per visiting browser's IP,
 * which broke almost immediately under real multi-visitor testing (every
 * browser competing for the same shared daily quota). The relayer
 * transfers from a dedicated treasury wallet funded once, out of band, so
 * each student gets funded independently of that shared quota. Still not
 * a real mainnet-grade design (a production deployment would want its own
 * abuse controls beyond the balance-check idempotency here -- see the
 * relayer's own doc comment), but solves the actual problem for a free
 * testing deployment.
 */
async function relayFund(pubkey: PublicKey): Promise<void> {
  const res = await fetch(`/api/relay-fund/${pubkey.toBase58()}`, { method: "POST" });
  if (!res.ok) throw new Error(`relay funding failed: ${res.status}`);
}

class KeypairWallet implements SigningWallet {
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

/** Funds the student identity if its balance is too low to transact. */
export async function ensureStudentFunded(kp: Keypair, minSol = 0.05): Promise<void> {
  const balance = await connection.getBalance(kp.publicKey);
  if (balance < minSol * LAMPORTS_PER_SOL) {
    if (import.meta.env.DEV) {
      await airdrop(kp.publicKey, 1);
    } else {
      await relayFund(kp.publicKey);
    }
  }
}

export function programForStudent(kp: Keypair): Program<Decexam> {
  return programFor(new KeypairWallet(kp));
}

/** The signing wallet backing `programForStudent`, for callers that need to batch (see `sendInBatches` in solana.ts). */
export function walletForStudent(kp: Keypair): SigningWallet {
  return new KeypairWallet(kp);
}
