/**
 * The text a creator's wallet signs to prove it controls its address.
 *
 * Deterministic from (address, timestamp) -- shared verbatim between the
 * client (which signs it with EIP-191 `personal_sign`, see teacherAuth.ts)
 * and the server (which reconstructs it and recovers the signer), so no
 * server-side nonce storage is needed.
 *
 * `pubkey` is the wallet's checksummed `0x` address, exactly as the
 * request body carries it. The label inside the message is unchanged
 * from the Solana build on purpose: the two sides must agree byte for
 * byte, and a rename here without the matching rename there would lock
 * every creator out.
 */
export function walletChallengeMessage(pubkey: string, timestampMs: number): string {
  return `DecExam teacher sign-in\npubkey:${pubkey}\ntimestamp:${timestampMs}`;
}
