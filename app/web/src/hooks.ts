import { useCallback, useEffect, useRef, useState } from "react";
import * as anchor from "@coral-xyz/anchor";
import type { PublicKey } from "@solana/web3.js";
import { useConnection } from "@solana/wallet-adapter-react";
import { chainTime, readOnlyProgram, submissionPda } from "./solana";

export type QuestionAnswerKeyAccount = {
  accepted: Buffer[];
};

export type TestSessionAccount = {
  authority: PublicKey;
  name: string;
  signers: PublicKey[];
  threshold: number;
  approvals: PublicKey[];
  startTime: anchor.BN;
  isUnlocked: boolean;
  questionCount: number;
  durationSeconds: anchor.BN;
  questionsContentHash: number[];
  questionsUri: string;
  contentKeyCommitment: number[];
  /** Persisted once revealed -- zeroed/meaningless before `contentKeyRevealed`. */
  questionsDecryptionKey: number[];
  contentKeyRevealed: boolean;
  answerKeyCommitment: number[];
  revealedAnswerKey: QuestionAnswerKeyAccount[];
  keyRevealed: boolean;
  /** Signers who have approved revealing the answer key -- independent from `approvals`. */
  revealApprovals: PublicKey[];
  /** Persisted once revealed -- zeroed/meaningless before `keyRevealed`. */
  salt: number[];
  status: Record<string, unknown>;
  bump: number;
};

export type CandidateSubmissionAccount = {
  candidate: PublicKey;
  testSession: PublicKey;
  answers: Buffer[];
  timestamps: anchor.BN[];
  locked: boolean;
  score: number;
  scored: boolean;
  bump: number;
};

export type CertificateAccount = {
  testSession: PublicKey;
  candidate: PublicKey;
  score: number;
  questionCount: number;
  issuedAt: anchor.BN;
  bump: number;
};

export function useValidatorHealth(): boolean | null {
  const { connection } = useConnection();
  const [healthy, setHealthy] = useState<boolean | null>(null);

  useEffect(() => {
    const check = () =>
      connection
        .getVersion()
        .then(() => setHealthy(true))
        .catch(() => setHealthy(false));
    check();
    const interval = setInterval(check, 5000);
    return () => clearInterval(interval);
  }, [connection]);

  return healthy;
}

export function useBalance(publicKey: PublicKey | null): number | null {
  const { connection } = useConnection();
  const [balance, setBalance] = useState<number | null>(null);

  useEffect(() => {
    if (!publicKey) {
      setBalance(null);
      return;
    }
    const refresh = () =>
      connection
        .getBalance(publicKey)
        .then(setBalance)
        .catch(() => {});
    refresh();
    const interval = setInterval(refresh, 4000);
    return () => clearInterval(interval);
  }, [connection, publicKey]);

  return balance;
}

/**
 * Polls a TestSession (and, if `candidate` is given, its CandidateSubmission)
 * plus the chain clock every 2s. Uses the read-only program, so this works
 * for spectators with no wallet connected at all.
 *
 * Also returns `refresh()`, an immediate out-of-band poll callers can
 * invoke right after their own mutating action (approve/unlock/end
 * test/finalize) confirms -- otherwise the UI only reflects that change
 * whenever the next 2s tick happens to land, which reads as "the button
 * doesn't update -- I have to reload the page" if a poll fired just
 * before the transaction confirmed and the next one is still a couple
 * seconds out.
 */
export function useTestSessionState(sessionPda: PublicKey | null, candidate: PublicKey | null) {
  const [session, setSession] = useState<TestSessionAccount | null>(null);
  const [submission, setSubmission] = useState<CandidateSubmissionAccount | null>(null);
  const [now, setNow] = useState<number | null>(null);
  // Distinguishes "haven't polled yet for this candidate" from "polled and
  // genuinely found nothing" -- without this, switching to a new candidate
  // (e.g. clicking a roll number's "details" link) briefly renders
  // `!submission` as true during the first RPC round-trip, which looks
  // identical to a real "no submission found" result for a second or two.
  const [loaded, setLoaded] = useState(false);
  const pollRef = useRef<() => void>(() => {});

  // Depend on the base58 string, not the PublicKey object: some callers
  // derive `candidate` from `Keypair.publicKey`, which constructs a new
  // PublicKey instance on every access -- an object-identity dependency
  // would restart this effect (and reset session/submission to null) on
  // every render, forever.
  const sessionKey = sessionPda?.toBase58() ?? null;
  const candidateKey = candidate?.toBase58() ?? null;

  useEffect(() => {
    setSession(null);
    setSubmission(null);
    setLoaded(false);
    if (!sessionPda) return;

    let cancelled = false;
    const poll = async () => {
      try {
        const acc = await readOnlyProgram.account.testSession.fetch(sessionPda);
        if (!cancelled) setSession(acc as unknown as TestSessionAccount);
      } catch {
        // not created yet
      }
      if (candidate) {
        try {
          const subPda = submissionPda(sessionPda, candidate);
          const acc = await readOnlyProgram.account.candidateSubmission.fetch(subPda);
          if (!cancelled) setSubmission(acc as unknown as CandidateSubmissionAccount);
        } catch {
          if (!cancelled) setSubmission(null);
        }
      }
      try {
        const t = await chainTime();
        if (!cancelled) setNow(t);
      } catch {
        // ignore
      }
      if (!cancelled) setLoaded(true);
    };
    pollRef.current = () => {
      poll();
    };
    poll();
    const interval = setInterval(poll, 2000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional, see comment above
  }, [sessionKey, candidateKey]);

  const refresh = useCallback(() => pollRef.current(), []);

  return { session, submission, now, refresh, loaded };
}
