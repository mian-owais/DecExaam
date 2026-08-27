import nacl from "tweetnacl";
import bs58 from "bs58";
import { walletChallengeMessage } from "../src/walletChallenge.js";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/**
 * Verifies a wallet actually controls the claimed pubkey -- the
 * Sign-In-with-Solana check that stands in for server-side creator identity,
 * since this app otherwise has none (see api/_auth.ts's requireTeacherWallet,
 * which trusts the JWT this issues). Rejects a timestamp outside a 5-minute
 * window so a captured signature can't be replayed indefinitely.
 */
export function verifyWalletSignature(pubkey: string, timestampMs: number, signatureB64: string): boolean {
  if (Math.abs(Date.now() - timestampMs) > CHALLENGE_TTL_MS) return false;
  try {
    const message = new TextEncoder().encode(walletChallengeMessage(pubkey, timestampMs));
    const signature = Buffer.from(signatureB64, "base64");
    const publicKeyBytes = bs58.decode(pubkey);
    return nacl.sign.detached.verify(message, signature, publicKeyBytes);
  } catch {
    return false;
  }
}
