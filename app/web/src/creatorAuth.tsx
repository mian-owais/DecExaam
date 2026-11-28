import { createContext, useContext, useState, type ReactNode } from "react";
import { useEnsureTeacherSession } from "./teacherAuth";
import { fetchCreatorStatus, type CreatorStatus } from "./creatorApi";
import type { Tier } from "./pricingRules";
import { isLocalDev } from "./localDev";

type CreatorAuthValue = {
  // null = not checked yet this session, distinct from any real status.
  status: CreatorStatus | null;
  rejectionReason: string | null;
  freeTestsUsed: number;
  // Admin-assigned (see AdminCreators.tsx) -- defaults to "free" until checkStatus() resolves.
  tier: Tier;
  checking: boolean;
  error: string | null;
  checkStatus: () => Promise<CreatorStatus>;
};

const CreatorAuthContext = createContext<CreatorAuthValue | null>(null);

/**
 * Deliberately NOT auto-fetched on mount, unlike StudentAuthProvider's
 * plain cookie check -- checkStatus() first has to establish a
 * teacher-wallet session (useEnsureTeacherSession), which may prompt a
 * wallet signature. This app's existing precedent
 * (TeacherRegistrationRequests.tsx, teacherAuth.ts's own doc comment) is
 * to only ever ask for that lazily, tied to an actual creator-facing page
 * mounting -- never automatically the instant a wallet connects anywhere
 * in the app. See RequireApprovedCreator (App.tsx) and CreatorLogin.tsx
 * for the two places that call checkStatus().
 */
export function CreatorAuthProvider({ children }: { children: ReactNode }) {
  const ensureTeacherSession = useEnsureTeacherSession();
  const [status, setStatus] = useState<CreatorStatus | null>(null);
  const [rejectionReason, setRejectionReason] = useState<string | null>(null);
  const [freeTestsUsed, setFreeTestsUsed] = useState(0);
  const [tier, setTier] = useState<Tier>("free");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Re-callable, not just mount-once: CreateSession.tsx calls this again
  // after a successful free-tier record-test, since the credit it just
  // consumed would otherwise leave this context's freeTestsUsed stale
  // for the rest of the session (nothing else re-triggers a refetch).
  const checkStatus = async (): Promise<CreatorStatus> => {
    setChecking(true);
    setError(null);
    try {
      await ensureTeacherSession();
      // LOCAL DEVELOPMENT ONLY (see localDev.ts). `vite dev` against a
      // local Hardhat node has no API and no database to hold an approval,
      // so the connected wallet is treated as an approved creator on the
      // most permissive tier ("extended": up to 120 questions, no student
      // cap). `isLocalDev` is the literal `false` in every production
      // build, so this branch is not shipped. The contract's own checks
      // are untouched either way.
      if (isLocalDev) {
        setStatus("approved");
        setRejectionReason(null);
        setFreeTestsUsed(0);
        setTier("extended");
        return "approved";
      }
      const result = await fetchCreatorStatus();
      setStatus(result.status);
      setRejectionReason(result.rejectionReason ?? null);
      setFreeTestsUsed(result.freeTestsUsed);
      setTier(result.tier);
      return result.status;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      throw err;
    } finally {
      setChecking(false);
    }
  };

  return (
    <CreatorAuthContext.Provider value={{ status, rejectionReason, freeTestsUsed, tier, checking, error, checkStatus }}>
      {children}
    </CreatorAuthContext.Provider>
  );
}

export function useCreatorAuth(): CreatorAuthValue {
  const ctx = useContext(CreatorAuthContext);
  if (!ctx) throw new Error("useCreatorAuth must be used within a CreatorAuthProvider");
  return ctx;
}
