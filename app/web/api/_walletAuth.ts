import nacl from "tweetnacl";
import bs58 from "bs58";
import { and, eq, lt } from "drizzle-orm";
import { walletChallengeMessage } from "../src/walletChallenge.js";
import { db } from "./_db.js";
import { usedWalletChallenges } from "../src/db/schema.js";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/**
 * Verifies a wallet actually controls the claimed pubkey -- the
 * Sign-In-with-Solana check that stands in for server-side creator identity,
 * since this app otherwise has none (see api/_auth.ts's requireTeacherWallet,
 * which trusts the JWT this issues).
 *
 * Signature-only, and therefore *not* sufficient on its own: see
 * `consumeWalletChallenge` below for why.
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

export type WalletChallengeOutcome = "ok" | "bad-signature" | "replayed";

/**
 * Verifies the signature **and** burns the challenge, so each signed
 * message mints at most one session.
 *
 * The signature check alone proves possession of the key at some point
 * inside a five-minute window; it does not prove the presenter is the
 * holder. Anyone who captured the signed payload within that window --
 * from a log, an error report, a proxy, a shared browser session -- could
 * replay it and receive a teacher session, which authorises the endpoint
 * that decrypts student national ID numbers
 * (api/tests/[pda]/requests.ts). Five minutes is short, but "short" is not
 * "single-use".
 *
 * Single-use is enforced by the unique index on
 * `(wallet, timestamp_ms)`, not by a read-then-write: a replay is an
 * insert conflict, so two concurrent requests presenting the same
 * signature cannot both be told they are first. A check-then-act would
 * have had exactly that race, and on a serverless platform the two
 * requests are likely to be in different instances with no shared memory
 * to arbitrate.
 *
 * The timestamp bound still does the bulk of the work: it caps how long a
 * captured signature is worth replaying at all, and is what lets the
 * burnt-challenge table stay small enough to prune on a simple age sweep.
 */
export async function consumeWalletChallenge(
  pubkey: string,
  timestampMs: number,
  signatureB64: string
): Promise<WalletChallengeOutcome> {
  if (!verifyWalletSignature(pubkey, timestampMs, signatureB64)) return "bad-signature";

  try {
    const inserted = await db()
      .insert(usedWalletChallenges)
      .values({ wallet: pubkey, timestampMs })
      .onConflictDoNothing({
        target: [usedWalletChallenges.wallet, usedWalletChallenges.timestampMs],
      })
      .returning({ wallet: usedWalletChallenges.wallet });

    // Empty means the conflict target already held this pair.
    return inserted.length === 0 ? "replayed" : "ok";
  } catch (err) {
    // Fail closed. A sign-in that cannot be recorded as single-use is a
    // sign-in that cannot be proven not to be a replay, and the thing it
    // unlocks is student ID decryption -- so refusing is the safe
    // direction, even though it means a database outage blocks teacher
    // logins rather than silently downgrading them to replayable.
    console.error("Could not record wallet challenge as used:", err);
    throw err;
  }
}

/**
 * Drops burnt challenges that have aged out of the replay window.
 *
 * Once a row is older than the TTL, `verifyWalletSignature` would refuse
 * the same payload on timestamp grounds alone, so keeping it buys nothing.
 * Best-effort and fire-and-forget: a failed prune leaves rows that are
 * merely redundant, and must never fail the sign-in it rides along with.
 */
export async function pruneExpiredWalletChallenges(): Promise<void> {
  try {
    await db()
      .delete(usedWalletChallenges)
      .where(lt(usedWalletChallenges.usedAt, new Date(Date.now() - CHALLENGE_TTL_MS)));
  } catch {
    /* redundant rows are harmless */
  }
}

/** Exported for tests and for callers that need the window's length. */
export const WALLET_CHALLENGE_TTL_MS = CHALLENGE_TTL_MS;

// Re-exported so a caller doing its own lookup does not have to import
// drizzle's operators alongside this module.
export { and, eq };
