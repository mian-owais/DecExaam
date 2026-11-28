import { useCallback } from "react";
import { useWallet } from "./evm/wallet";
import { isLocalDev } from "./localDev";
import { walletChallengeMessage } from "./walletChallenge";

const CACHE_KEY = "decexam:teacherSessionPubkey";
// Well under the 7-day cookie TTL (api/_auth.ts) and the 5-minute signature
// window (api/_walletAuth.ts) -- just avoids re-prompting for a signature
// on every page load within one browsing session. Not a security boundary:
// every teacher-only endpoint re-verifies the actual httpOnly cookie itself.
const CACHE_TTL_MS = 60 * 60 * 1000;

type CacheEntry = { pubkey: string; expiresAt: number };

function readCache(): CacheEntry | null {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as CacheEntry) : null;
  } catch {
    return null;
  }
}

function writeCache(pubkey: string) {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify({ pubkey, expiresAt: Date.now() + CACHE_TTL_MS }));
  } catch {
    // sessionStorage unavailable (private mode, etc.) -- harmless, just re-signs next time.
  }
}

/**
 * Returns a function that makes sure the server knows which wallet this
 * browser controls, signing a challenge if it does not yet.
 *
 * The proof is an EIP-191 `personal_sign` of `walletChallengeMessage`
 * over the wallet's address and the current time. The server recovers
 * the signer from the signature, checks it is the claimed address and
 * that the timestamp is fresh, and sets an httpOnly cookie. The request
 * is
 *
 *   POST /api/auth/wallet-session
 *   { pubkey: <checksummed 0x address>, timestamp: <ms>, signature: <0x + 130 hex> }
 *
 * (`pubkey` kept its field name; it now carries an address.)
 *
 * Asked for lazily, by the creator-facing page that needs it -- never the
 * instant a wallet connects -- and at most once an hour per address.
 *
 * LOCAL DEVELOPMENT ONLY (`isLocalDev`, see localDev.ts): under `vite
 * dev` against a local Hardhat node there is no API to sign in to, so
 * this resolves true without signing or calling anything. The condition
 * is compiled to `false` in every production build.
 */
export function useEnsureTeacherSession() {
  const { address, signMessage } = useWallet();

  return useCallback(async (): Promise<boolean> => {
    if (!address) throw new Error("connect a wallet first");
    if (isLocalDev) return true;

    const cached = readCache();
    if (cached && cached.pubkey === address && cached.expiresAt > Date.now()) return true;

    const timestamp = Date.now();
    const message = walletChallengeMessage(address, timestamp);
    let signature: string;
    try {
      signature = await signMessage(message);
    } catch (err) {
      const reason = (err as { shortMessage?: string } | null)?.shortMessage ?? (err instanceof Error ? err.message : String(err));
      throw new Error(`wallet declined the sign-in request: ${reason}`);
    }

    const res = await fetch("/api/auth/wallet-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pubkey: address, timestamp, signature }),
      credentials: "include",
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}) as { error?: string });
      throw new Error(body.error || `sign-in failed (${res.status})`);
    }
    writeCache(address);
    return true;
  }, [address, signMessage]);
}
