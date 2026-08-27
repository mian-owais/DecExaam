import { useCallback } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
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
 * Establishes (or reuses) a teacher-scoped session cookie by having the
 * connected wallet sign a short challenge -- the Sign-In-with-Solana step
 * every teacher-only API endpoint (registration requests, batch-register)
 * requires, since this app has no other server-side notion of "who created
 * this test" (see api/_walletAuth.ts).
 */
export function useEnsureTeacherSession() {
  const { publicKey, signMessage } = useWallet();

  return useCallback(async (): Promise<boolean> => {
    if (!publicKey) throw new Error("connect a wallet first");
    const pubkey = publicKey.toBase58();

    const cached = readCache();
    if (cached && cached.pubkey === pubkey && cached.expiresAt > Date.now()) return true;

    if (!signMessage) {
      throw new Error("this wallet doesn't support signing a message -- try Phantom or Solflare");
    }

    const timestamp = Date.now();
    const message = walletChallengeMessage(pubkey, timestamp);
    let signatureBytes: Uint8Array;
    try {
      signatureBytes = await signMessage(new TextEncoder().encode(message));
    } catch (err) {
      throw new Error(`wallet declined the sign-in request: ${err instanceof Error ? err.message : String(err)}`);
    }
    const signature = Buffer.from(signatureBytes).toString("base64");

    const res = await fetch("/api/auth/wallet-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pubkey, timestamp, signature }),
      credentials: "include",
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}) as { error?: string });
      throw new Error(body.error || `sign-in failed (${res.status})`);
    }
    writeCache(pubkey);
    return true;
  }, [publicKey, signMessage]);
}
