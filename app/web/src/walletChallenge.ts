/** Deterministic from (pubkey, timestamp) -- shared verbatim between the client (signs it) and api/_walletAuth.ts (reconstructs and verifies it), so no server-side nonce storage is needed. */
export function walletChallengeMessage(pubkey: string, timestampMs: number): string {
  return `DecExam teacher sign-in\npubkey:${pubkey}\ntimestamp:${timestampMs}`;
}
