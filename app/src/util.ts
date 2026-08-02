import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
} from "@solana/web3.js";
import { createHash } from "crypto";
import type { Decexam } from "../../target/types/decexam";
import idl from "../../target/idl/decexam.json";

// Read from the IDL rather than hardcoded separately -- see the identical
// comment in app/web/src/solana.ts for why a literal here drifts out of
// sync with whatever program ID actually gets deployed locally.
export const PROGRAM_ID = new PublicKey(idl.address);

export const connection = new Connection("http://127.0.0.1:8899", "confirmed");

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function sha256(...parts: Uint8Array[]): Buffer {
  const hasher = createHash("sha256");
  for (const part of parts) hasher.update(part);
  return hasher.digest();
}

/** Funds `kp` with `sol` SOL and waits for the airdrop to confirm. */
export async function airdrop(kp: Keypair, sol = 5): Promise<void> {
  const sig = await connection.requestAirdrop(
    kp.publicKey,
    sol * LAMPORTS_PER_SOL
  );
  const latest = await connection.getLatestBlockhash();
  await connection.confirmTransaction({ signature: sig, ...latest });
}

/**
 * Builds a Program bound to `kp` as both fee payer and default signer, so
 * `.rpc()` calls are sent and signed as that actor without needing an
 * explicit `.signers([...])` on every call site.
 */
export function programAs(kp: Keypair): Program<Decexam> {
  const provider = new anchor.AnchorProvider(
    connection,
    new anchor.Wallet(kp),
    { commitment: "confirmed" }
  );
  return new anchor.Program<Decexam>(idl as Decexam, provider);
}

export function testSessionPda(
  authority: PublicKey,
  testId: anchor.BN
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("test_session"), authority.toBuffer(), testId.toArrayLike(Buffer, "le", 8)],
    PROGRAM_ID
  )[0];
}

export function submissionPda(
  testSession: PublicKey,
  candidate: PublicKey
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("submission"), testSession.toBuffer(), candidate.toBuffer()],
    PROGRAM_ID
  )[0];
}

/** Current on-chain unix timestamp, per the cluster's own clock sysvar. */
export async function chainTime(): Promise<number> {
  const slot = await connection.getSlot();
  const blockTime = await connection.getBlockTime(slot);
  if (blockTime === null) throw new Error("cluster returned no block time");
  return blockTime;
}

/** Re-throws with the decoded Anchor program error message, if there is one. */
export function describeError(err: unknown): string {
  if (err instanceof anchor.AnchorError) {
    return `${err.error.errorCode.code} (${err.error.errorMessage})`;
  }
  return String(err);
}
