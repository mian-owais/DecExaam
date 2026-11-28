import { verifyMessage } from "ethers";
import { and, eq, lt } from "drizzle-orm";
import { walletChallengeMessage } from "../src/walletChallenge.js";
import { db } from "./_db.js";
import { usedWalletChallenges } from "../src/db/schema.js";
import { parseWallet } from "./_ids.js";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/** `personal_sign` output: r (32 bytes) + s (32) + v (1), hex-encoded. */
const SIGNATURE_RE = /^0x[0-9a-fA-F]{130}$/;

/**
 * Verifies a wallet actually controls the claimed address -- the
 * sign-in-with-wallet check that stands in for server-side creator
 * identity, since this app otherwise has none (see api/_auth.ts's
 * requireTeacherWallet, which trusts the JWT this issues).
 *
 * The client signs `walletChallengeMessage(pubkey, timestamp)` with
 * `personal_sign` (EIP-191), and sends the 65-byte signature as `0x` hex.
 * An ECDSA signature is not checked *against* an address the way an
 * Ed25519 one is checked against a public key: the signer's address is
 * recovered from the signature and the message, and then compared. So the
 * message has to be rebuilt from `pubkey` exactly as it was received --
 * the address is part of the signed text, and a checksummed and a
 * lowercase spelling are different text -- while the comparison afterwards
 * is case-insensitive, because they are the same account.
 *
 * Only externally-owned accounts can pass this. A smart-contract wallet has
 * no key to recover; supporting one means an EIP-1271 `isValidSignature`
 * call to chain, which this deliberately does not make.
 *
 * Signature-only, and therefore *not* sufficient on its own: see
 * `consumeWalletChallenge` below for why.
 */
export function verifyWalletSignature(pubkey: string, timestampMs: number, signature: string): boolean {
  // Checked as a type, not just a value: the timestamp goes into the signed
  // text, and a string "1700000000000" would produce the same text as the
  // number while slipping past arithmetic written for numbers.
  if (typeof timestampMs !== "number" || !Number.isSafeInteger(timestampMs)) return false;
  if (Math.abs(Date.now() - timestampMs) > CHALLENGE_TTL_MS) return false;
  if (parseWallet(pubkey) === null) return false;
  if (typeof signature !== "string" || !SIGNATURE_RE.test(signature)) return false;
  try {
    const recovered = verifyMessage(walletChallengeMessage(pubkey, timestampMs), signature);
    return recovered.toLowerCase() === pubkey.toLowerCase();
  } catch {
    // ethers throws on a malformed signature (a bad `v`, a non-canonical
    // `s`) rather than recovering a wrong address.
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
 * The row is keyed on the **lowercase** address. The same wallet signing
 * in under two spellings of its address produces two different messages
 * and so two valid signatures, but a replayed one is always the same
 * spelling at the same timestamp -- lowercasing just keeps this table in
 * the one form every other wallet column uses (see api/_ids.ts).
 *
 * The timestamp bound still does the bulk of the work: it caps how long a
 * captured signature is worth replaying at all, and is what lets the
 * burnt-challenge table stay small enough to prune on a simple age sweep.
 */
export async function consumeWalletChallenge(
  pubkey: string,
  timestampMs: number,
  signature: string
): Promise<WalletChallengeOutcome> {
  if (!verifyWalletSignature(pubkey, timestampMs, signature)) return "bad-signature";

  try {
    const inserted = await db()
      .insert(usedWalletChallenges)
      .values({ wallet: pubkey.toLowerCase(), timestampMs })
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
