import { Program } from "@coral-xyz/anchor";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import type { Decexam } from "../../../target/types/decexam";
import { airdrop, connection, programFor, type SigningWallet } from "./solana";

/**
 * Students never touch a wallet extension. Their identity is a keypair
 * deterministically derived from their roll number (see `rollNumber.ts`),
 * auto-funded on localnet/devnet, signing silently -- no popups.
 *
 * This only works because `submit_answer`/`submit_test` are low-stakes,
 * per-candidate actions; a real mainnet deployment would need a
 * fee-payer/relayer service to fund these accounts instead of a direct
 * faucet airdrop, which is out of scope here.
 */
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

/** Airdrops the student identity if its balance is too low to transact. */
export async function ensureStudentFunded(kp: Keypair, minSol = 0.05): Promise<void> {
  const balance = await connection.getBalance(kp.publicKey);
  if (balance < minSol * LAMPORTS_PER_SOL) {
    await airdrop(kp.publicKey, 1);
  }
}

export function programForStudent(kp: Keypair): Program<Decexam> {
  return programFor(new KeypairWallet(kp));
}
