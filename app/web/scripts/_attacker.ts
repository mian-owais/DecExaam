import { Keypair, PublicKey } from "@solana/web3.js";
import { createHash } from "node:crypto";

/**
 * The derivation an attacker would try: `sha256(session || u32le(roll))`,
 * which is the scheme DecExam used before exam codes. It needs only public
 * data, so anyone with a session link could reconstruct every student's key.
 *
 * Kept here, in scripts, solely so the verification scripts can show that
 * it now reaches nothing. The app itself contains no copy of it.
 */
export function attackerKeypair(session: PublicKey, rollNumber: number): Keypair {
  const roll = Buffer.alloc(4);
  roll.writeUInt32LE(rollNumber, 0);
  const seed = createHash("sha256").update(Buffer.concat([session.toBuffer(), roll])).digest();
  return Keypair.fromSeed(new Uint8Array(seed));
}
