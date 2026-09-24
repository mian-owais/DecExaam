import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { useAnchorWallet, useWallet } from "@solana/wallet-adapter-react";
import Badge, { type BadgeTone } from "../components/Badge";
import Stepper from "../components/Stepper";
import ApprovalProgress from "../components/ApprovalProgress";
import EmptyState from "../components/EmptyState";
import Skeleton from "../components/Skeleton";
import TransactionModal, { type TxPhase } from "../components/TransactionModal";
import { useLocalClock, useTestSessionState } from "../hooks";
import { useLog } from "../log";
import { loadAnswerKey } from "../answerKeyStore";
import { loadPaperKey } from "../paperKeyStore";
import { saveRecentSession } from "../recentSession";
import { canonicalizeAnswerKeyEntry } from "../answerKey";
import { deriveCandidatePdas, fetchSessionRosterStats, listRegistrations, type SessionRosterStats, type StudentRegistrationAccount } from "../rollNumber";
import { describeError, programFor, readOnlyProgram, sendInBatches, statusLabel } from "../solana";

const REVEAL_CHUNK_SIZE = 10;

const LIFECYCLE_STEPS = [
  { key: "created", label: "Created" },
  { key: "unlocked", label: "Unlocked" },
  { key: "ended", label: "Ended" },
  { key: "completed", label: "Completed" },
];

function shorten(base58: string): string {
  return `${base58.slice(0, 6)}...${base58.slice(-6)}`;
}

function statusTone(status: string | null): BadgeTone {
  switch (status) {
    case "unlocked":
      return "accent";
    case "ended":
      return "warning";
    case "completed":
      return "success";
    default:
      return "neutral";
  }
}

function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

type StepState = "done" | "current" | "locked";

type ActionStep = {
  key: string;
  title: string;
  reason: string;
  state: StepState;
  primary: { label: string; onClick: () => void; disabled: boolean };
};

export default function SessionDashboard() {
  const navigate = useNavigate();
  const { pda } = useParams<{ pda: string }>();
  const sessionPda = useMemo(() => {
    try {
      return pda ? new PublicKey(pda) : null;
    } catch {
      return null;
    }
  }, [pda]);

  const { publicKey, connected } = useWallet();
  const anchorWallet = useAnchorWallet();
  const { session, now, refresh } = useTestSessionState(sessionPda, null);
  const localNow = useLocalClock(now);
  const { log } = useLog();
  const [busy, setBusy] = useState(false);
  const [roster, setRoster] = useState<StudentRegistrationAccount[]>([]);
  const [rosterLoaded, setRosterLoaded] = useState(false);
  const [stats, setStats] = useState<SessionRosterStats | null>(null);
  const [copied, setCopied] = useState(false);
  const [modal, setModal] = useState<{ title: string; summary: string[]; phase: TxPhase; retry: () => void } | null>(
    null
  );

  useEffect(() => {
    if (sessionPda) saveRecentSession(sessionPda.toBase58());
  }, [sessionPda]);

  const refreshRoster = useCallback(() => {
    if (!sessionPda) return;
    listRegistrations(sessionPda)
      .then((r) => {
        setRoster(r);
        setRosterLoaded(true);
      })
      .catch((err) => {
        log(`error: failed to load roster: ${describeError(err)}`);
        setRosterLoaded(true);
      });
  }, [sessionPda, log]);

  useEffect(() => {
    refreshRoster();
  }, [refreshRoster]);

  /**
   * `knownRoster` skips the getProgramAccounts scan inside
   * fetchSessionRosterStats. The roster-driven effect below has just
   * fetched exactly that set of accounts for the table, so without this
   * every page load scanned the same roster twice on the most
   * credit-expensive RPC method the app makes. Callers that run after a
   * mutation pass nothing and re-scan, which is the correct behaviour when
   * the roster itself may have changed.
   */
  const refreshStats = useCallback(
    (knownRoster?: StudentRegistrationAccount[]) => {
      if (!sessionPda) return;
      fetchSessionRosterStats(sessionPda, session?.questionCount, knownRoster)
        .then(setStats)
        .catch(() => {
          // Best-effort -- the hero/metric cards fall back to `roster.length` alone.
        });
      // eslint-disable-next-line react-hooks/exhaustive-deps -- session is read
      // for its questionCount only (a fixed value for a given test, never
      // reassigned after creation); depending on the whole object would
      // re-fire this on every 6s poll tick instead of just when sessionPda changes.
    },
    [sessionPda]
  );

  // Waits for the roster before running. `roster` is in the dependency list
  // so the stats follow it, but on mount it is still empty -- which fired
  // this once against an empty roster and again the moment the real one
  // landed: two identical getProgramAccounts calls per page load, on the
  // most credit-expensive RPC method the app makes, half of them wasted.
  useEffect(() => {
    if (!rosterLoaded) return;
    refreshStats(roster);
  }, [refreshStats, roster, rosterLoaded]);

  const handleCopyPda = () => {
    if (!sessionPda) return;
    navigator.clipboard.writeText(sessionPda.toBase58()).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const closeModal = () => setModal(null);

  const requireProgram = () => {
    if (!anchorWallet || !publicKey) throw new Error("connect a wallet first");
    return { program: programFor(anchorWallet), publicKey, wallet: anchorWallet };
  };

  const runSimple = async (
    title: string,
    summary: string[],
    action: () => Promise<string>,
    successMessage: string,
    retry: () => void
  ) => {
    setBusy(true);
    setModal({ title, summary, phase: { kind: "awaiting-wallet" }, retry });
    try {
      const sig = await action();
      log(successMessage, { silent: true });
      setModal({ title, summary, phase: { kind: "success", signatures: [sig], message: successMessage }, retry });
      refresh();
      refreshStats();
    } catch (err) {
      const message = describeError(err);
      log(`error: ${message}`, { silent: true });
      setModal({ title, summary, phase: { kind: "error", message }, retry });
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = () =>
    runSimple(
      "Approve unlock",
      [
        "Record your authority approval on Solana",
        "Move the test one approval closer to unlock",
        "Be permanently recorded in the on-chain audit trail",
      ],
      async () => {
        const { program, publicKey } = requireProgram();
        if (!sessionPda) throw new Error("invalid test");
        return program.methods.approveUnlock().accounts({ signer: publicKey, testSession: sessionPda }).rpc();
      },
      "approved as connected wallet",
      handleApprove
    );

  // Dual-purpose: pre-unlock, this both unlocks and (when the connected
  // wallet is the authority and this browser holds the question-paper key
  // -- see paperKeyStore.ts) reveals the content key in the SAME
  // transaction, since reveal_content_key only needs `is_unlocked`, which
  // unlock_session itself just set earlier in that same transaction (same
  // reasoning as handleFinalizeAll below). Post-unlock, the button is
  // relabeled to just do that reveal on its own -- a fallback for when
  // someone else's wallet triggered the unlock before this one could.
  const handleUnlock = async () => {
    setBusy(true);
    const title = session?.isUnlocked ? "Reveal question-paper key" : "Unlock test";
    const summary = session?.isUnlocked
      ? ["Reveal this browser's copy of the question-paper decryption key on-chain"]
      : [
          "Flip the test to Unlocked once threshold approvals and the start time are both met",
          "If this browser holds the question-paper key, reveal it in the same transaction",
        ];
    setModal({ title, summary, phase: { kind: "awaiting-wallet" }, retry: handleUnlock });
    try {
      const { program, publicKey, wallet } = requireProgram();
      if (!sessionPda) throw new Error("invalid test");
      if (!session) throw new Error("test not loaded");

      const instructions: TransactionInstruction[] = [];
      if (!session.isUnlocked) {
        instructions.push(await program.methods.unlockSession().accounts({ testSession: sessionPda }).instruction());
      }

      const isAuthority = session.authority.equals(publicKey);
      const paperKey = isAuthority && !session.contentKeyRevealed ? loadPaperKey(sessionPda) : null;
      if (paperKey) {
        instructions.push(
          await program.methods.revealContentKey(Array.from(paperKey)).accounts({ testSession: sessionPda }).instruction()
        );
      }

      if (instructions.length === 0) {
        const message = session.isUnlocked
          ? "Nothing to do -- the question-paper key is already revealed, or this browser doesn't hold it."
          : "Nothing to do.";
        log(`info: ${message}`, { silent: true });
        setModal({ title, summary, phase: { kind: "info", message }, retry: handleUnlock });
        return;
      }

      const signatures: string[] = [];
      await sendInBatches(wallet, instructions, 10, (sig) => signatures.push(sig));
      const successMessage = !session.isUnlocked
        ? paperKey
          ? "Test unlocked and question-paper key revealed."
          : "Test unlocked."
        : "Question-paper key revealed.";
      log(successMessage, { silent: true });
      setModal({ title, summary, phase: { kind: "success", signatures, message: successMessage }, retry: handleUnlock });
      refresh();
      refreshStats();
    } catch (err) {
      const message = describeError(err);
      log(`error: ${message}`, { silent: true });
      setModal({ title, summary, phase: { kind: "error", message }, retry: handleUnlock });
    } finally {
      setBusy(false);
    }
  };

  // `unlock_session` is already permissionless on-chain -- anyone can call
  // it once threshold approvals and start_time are both met (see that
  // instruction's own doc comment). The only thing that used to make it
  // manual was this dashboard waiting for a click. Auto-fires handleUnlock
  // the first time this authority wallet is connected here with something
  // real left to do, so a creator who simply has the dashboard open at (or
  // after) the scheduled start doesn't have to click anything -- the
  // wallet's own approval popup is the only remaining step, since no dApp
  // can sign a transaction without it.
  //
  // Keyed to `sessionPda` (not just a plain boolean) so it fires again for
  // a different test, but only once per test per mount -- if the wallet
  // popup this triggers is rejected or fails, the "Unlock test"/"Reveal
  // question-paper key" button (built on this exact same handleUnlock)
  // remains as the retry path; this effect deliberately never re-fires on
  // its own to avoid repeatedly surprising the creator with a popup they
  // already dismissed once.
  const autoUnlockAttemptedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!sessionPda || !session || !connected || !publicKey || busy) return;
    if (!session.authority.equals(publicKey)) return;
    if (autoUnlockAttemptedFor.current === sessionPda.toBase58()) return;

    const approvalsMet = session.approvals.length >= session.threshold;
    const timeReached = now !== null && now >= session.startTime.toNumber();
    if (!approvalsMet || !timeReached) return;

    const needsUnlock = !session.isUnlocked;
    const needsReveal = session.isUnlocked && !session.contentKeyRevealed && loadPaperKey(sessionPda) !== null;
    if (!needsUnlock && !needsReveal) return;

    autoUnlockAttemptedFor.current = sessionPda.toBase58();
    handleUnlock();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handleUnlock
    // closes over session/sessionPda/etc. and is recreated every render,
    // but isn't a meaningful dependency here: the guards above (the ref,
    // the eligibility checks) are what decide whether to fire, not the
    // callback's identity.
  }, [sessionPda, session, connected, publicKey, busy, now]);

  // Dual-purpose, exactly like handleUnlock above: pre-end, this both ends
  // the exam and (when the connected wallet is the authority and this
  // browser holds the answer key -- see answerKeyStore.ts) reveals it in
  // the SAME transaction, since reveal_answer_key only needs status ==
  // Ended, which end_test itself just set earlier in that same
  // transaction. Post-end, the button is relabeled to just do that reveal
  // on its own -- a fallback for when a different browser (or one without
  // the answer key) ended the exam first.
  const handleEndTest = async () => {
    setBusy(true);
    const currentStatus = session ? statusLabel(session.status) : null;
    const alreadyEnded = currentStatus === "ended" || currentStatus === "completed";
    const title = alreadyEnded ? "Reveal answer key" : "End examination";
    const summary = alreadyEnded
      ? ["Reveal this browser's copy of the answer key on-chain"]
      : [
          "Flip the test status to Ended once the exam window has passed",
          "If this browser holds the answer key, reveal it in the same transaction",
        ];
    setModal({ title, summary, phase: { kind: "awaiting-wallet" }, retry: handleEndTest });
    try {
      const { program, publicKey, wallet } = requireProgram();
      if (!sessionPda) throw new Error("invalid test");
      if (!session) throw new Error("test not loaded");

      const instructions: TransactionInstruction[] = [];
      if (!alreadyEnded) {
        instructions.push(await program.methods.endTest().accounts({ testSession: sessionPda }).instruction());
      }

      const isAuthority = session.authority.equals(publicKey);
      const saved = isAuthority && !session.keyRevealed ? loadAnswerKey(sessionPda) : null;
      if (saved) {
        const table = saved.answerKey.map((entry) => ({
          accepted: canonicalizeAnswerKeyEntry(entry).map((v) => Buffer.from(v)),
        }));
        const salt = Array.from(saved.salt);
        for (let start = 0; start < table.length; start += REVEAL_CHUNK_SIZE) {
          const chunk = table.slice(start, start + REVEAL_CHUNK_SIZE);
          instructions.push(
            await program.methods.revealAnswerKey(start, chunk, salt).accounts({ testSession: sessionPda }).instruction()
          );
        }
      }

      if (instructions.length === 0) {
        const message = alreadyEnded
          ? "Nothing to do -- the answer key is already revealed, or this browser doesn't hold it."
          : "Nothing to do.";
        log(`info: ${message}`, { silent: true });
        setModal({ title, summary, phase: { kind: "info", message }, retry: handleEndTest });
        return;
      }

      const signatures: string[] = [];
      await sendInBatches(wallet, instructions, REVEAL_CHUNK_SIZE, (sig) => signatures.push(sig));
      const successMessage = !alreadyEnded ? (saved ? "Exam ended and answer key revealed." : "Exam ended.") : "Answer key revealed.";
      log(successMessage, { silent: true });
      setModal({ title, summary, phase: { kind: "success", signatures, message: successMessage }, retry: handleEndTest });
      refresh();
      refreshStats();
    } catch (err) {
      const message = describeError(err);
      log(`error: ${message}`, { silent: true });
      setModal({ title, summary, phase: { kind: "error", message }, retry: handleEndTest });
    } finally {
      setBusy(false);
    }
  };

  // Same auto-fire philosophy as the unlock effect above: end_test is
  // already permissionless once the exam window closes (same reasoning as
  // unlock_session), so the only thing making it manual was waiting for a
  // click. Fires the first time this authority wallet is connected here
  // with something real left to do; the button remains as the retry path
  // if the popup this triggers is rejected or fails.
  const autoEndAttemptedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!sessionPda || !session || !connected || !publicKey || busy) return;
    if (!session.authority.equals(publicKey)) return;
    if (autoEndAttemptedFor.current === sessionPda.toBase58()) return;

    const windowEnd = session.startTime.toNumber() + session.durationSeconds.toNumber();
    const windowClosed = now !== null && now >= windowEnd;
    if (!session.isUnlocked || !windowClosed) return;

    const currentStatus = statusLabel(session.status);
    const alreadyEnded = currentStatus === "ended" || currentStatus === "completed";
    const needsEnd = !alreadyEnded;
    const needsReveal = !session.keyRevealed && loadAnswerKey(sessionPda) !== null;
    if (!needsEnd && !needsReveal) return;

    autoEndAttemptedFor.current = sessionPda.toBase58();
    handleEndTest();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- same reasoning
    // as the unlock effect's own eslint-disable comment above.
  }, [sessionPda, session, connected, publicKey, busy, now]);

  // Combines reveal + score + certify into one batched wallet approval.
  // Multi-sig only ever gates unlock_session -- reveal_answer_key needs no
  // signer approvals at all, so this is purely an authority action; a
  // connected wallet that isn't the session authority has nothing to do
  // here (reveal/score/certify are all authority-gated on-chain too).
  // Re-runnable: every step is skipped if already done, so retrying after
  // a partial failure just picks up where it left off.
  const handleFinalizeAll = async () => {
    setBusy(true);
    const title = "Finalize results";
    const summary = ["Reveal the answer key on-chain", "Score every submitted student and issue their certificates"];
    setModal({ title, summary, phase: { kind: "awaiting-wallet" }, retry: handleFinalizeAll });
    try {
      const { program, publicKey, wallet } = requireProgram();
      if (!sessionPda) throw new Error("invalid test");
      if (!session) throw new Error("test not loaded");

      const isAuthority = session.authority.equals(publicKey);
      if (!isAuthority) {
        const message = "Only the test authority can finalize results.";
        log(`info: ${message}`, { silent: true });
        setModal({ title, summary, phase: { kind: "info", message }, retry: handleFinalizeAll });
        return;
      }

      const instructions: TransactionInstruction[] = [];
      const willReveal = !session.keyRevealed;
      const signatures: string[] = [];

      if (willReveal) {
        const saved = loadAnswerKey(sessionPda);
        if (!saved) throw new Error("answer key only known in the browser that created this test");
        const table = saved.answerKey.map((entry) => ({
          accepted: canonicalizeAnswerKeyEntry(entry).map((v) => Buffer.from(v)),
        }));
        const salt = Array.from(saved.salt);
        for (let start = 0; start < table.length; start += REVEAL_CHUNK_SIZE) {
          const chunk = table.slice(start, start + REVEAL_CHUNK_SIZE);
          instructions.push(
            await program.methods.revealAnswerKey(start, chunk, salt).accounts({ testSession: sessionPda }).instruction()
          );
        }
      }

      const candidates = await deriveCandidatePdas(sessionPda, roster);
      const [submissions, certificates] = await Promise.all([
        readOnlyProgram.account.candidateSubmission.fetchMultiple(candidates.map((c) => c.submission)),
        readOnlyProgram.account.certificate.fetchMultiple(candidates.map((c) => c.certificate)),
      ]);

      let scoredCount = 0;
      let issuedCount = 0;
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        const sub = submissions[i] as { scored: boolean } | null;
        // No submission (never sat the test) or already certified: nothing left to do.
        if (!sub || certificates[i]) continue;
        if (!sub.scored) {
          instructions.push(
            await program.methods
              .scoreSubmission()
              .accountsPartial({ testSession: sessionPda, submission: c.submission })
              .instruction()
          );
          scoredCount++;
        }
        instructions.push(
          await program.methods
            .issueCertificate()
            .accountsPartial({ testSession: sessionPda, submission: c.submission, certificate: c.certificate })
            .instruction()
        );
        issuedCount++;
      }

      if (instructions.length === 0) {
        const message = "Nothing to finalize -- answer key already revealed and every registered student already certified.";
        log(`info: ${message}`, { silent: true });
        setModal({ title, summary, phase: { kind: "info", message }, retry: handleFinalizeAll });
        return;
      }

      const batches = await sendInBatches(wallet, instructions, 10, (sig) => signatures.push(sig));
      const message =
        `Finalized in ${batches} signature${batches === 1 ? "" : "s"}: ` +
        `${willReveal ? "answer key revealed, " : ""}${scoredCount} scored, ${issuedCount} certificate${issuedCount === 1 ? "" : "s"} issued.`;
      log(message, { silent: true });
      setModal({ title, summary, phase: { kind: "success", signatures, message }, retry: handleFinalizeAll });
      refresh();
      refreshStats();
    } catch (err) {
      const message = describeError(err);
      log(`error: ${message}`, { silent: true });
      setModal({ title, summary, phase: { kind: "error", message }, retry: handleFinalizeAll });
    } finally {
      setBusy(false);
    }
  };

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Test dashboard</h2>
        <p className="hint error">that's not a valid test pubkey</p>
      </section>
    );
  }

  const status = session ? statusLabel(session.status) : null;
  const approvalsCount = session?.approvals.length ?? 0;
  const startTimeNum = session ? session.startTime.toNumber() : null;
  const durationNum = session ? session.durationSeconds.toNumber() : null;
  // localNow, not the raw polled `now`: the chain clock is only re-read once
  // a minute, so driving these off it directly leaves the countdown frozen
  // for 60s at a time and then jumping. See useLocalClock.
  const secondsUntilStart = startTimeNum !== null && localNow !== null ? startTimeNum - localNow : null;
  const secondsLeftInExam =
    startTimeNum !== null && durationNum !== null && localNow !== null
      ? startTimeNum + durationNum - localNow
      : null;
  // On-chain `TestStatus::Completed` only means "answer key revealed and
  // verified" (see state.rs) -- scoring submissions and issuing
  // certificates are separate instructions that can still be outstanding
  // even once `status` already reads "completed". `finalizeDone` is the
  // actual "nothing left to do" signal: every registered student has a
  // certificate. Using raw `status` alone for the badge/stepper made them
  // claim "done" while "Next required action: Finalize results" was still
  // showing right below -- two genuinely conflicting signals for the same
  // moment.
  const finalizeDone = !!stats && roster.length > 0 && stats.certificatesIssued >= roster.length;
  const stepIndex = finalizeDone
    ? LIFECYCLE_STEPS.length
    : Math.max(
        LIFECYCLE_STEPS.findIndex((s) => s.key === status),
        0
      );
  const base = `/session/${sessionPda.toBase58()}`;
  const timeReached = startTimeNum !== null && now !== null ? now >= startTimeNum : false;
  const approvalsMet = session ? approvalsCount >= session.threshold : false;
  const unlockDone = !!session?.isUnlocked && !!session?.contentKeyRevealed;
  const endDone = status === "ended" || status === "completed";
  const answerKeyRevealDone = !!session?.keyRevealed;

  const steps: ActionStep[] = session
    ? [
        {
          key: "register",
          title: "Register students",
          // No on-chain precondition gates this one -- it's first in the
          // array purely for guidance, so a freshly created test points a
          // creator at the roster before "Approve unlock" (whose real
          // gate is signer threshold, unrelated to registration). Guarded
          // on rosterLoaded so this doesn't flash "no students yet" for a
          // test that already has a roster while it's still loading.
          state: !rosterLoaded ? "locked" : roster.length > 0 ? "done" : "current",
          reason: !rosterLoaded
            ? "Loading the current roster..."
            : roster.length > 0
              ? `${roster.length} student${roster.length === 1 ? "" : "s"} registered.`
              : "No students are registered yet -- add at least one before this test can be finalized.",
          primary: {
            label: roster.length > 0 ? "Manage registrations" : "Register students",
            onClick: () => navigate(`${base}/register`),
            disabled: false,
          },
        },
        {
          key: "approve",
          title: "Approve unlock",
          // Done as soon as threshold is met, not only once someone's
          // actually clicked "Unlock session" -- unlock_session itself
          // requires threshold to already be met to succeed, so
          // approvalsMet is really just an earlier, equivalent signal.
          // Using session.isUnlocked here instead left this step (and the
          // "Next required action" callout) stuck showing "Approve unlock"
          // as current even after enough signers had already approved and
          // the real next step was to unlock.
          state: approvalsMet ? "done" : "current",
          reason: approvalsMet
            ? "Unlock threshold was met."
            : `${approvalsCount} / ${session.threshold} signer approvals so far.`,
          primary: { label: "Approve unlock", onClick: handleApprove, disabled: busy || !connected || session.isUnlocked },
        },
        {
          key: "unlock",
          title: session.isUnlocked ? "Reveal question-paper key" : "Unlock test",
          state: unlockDone ? "done" : approvalsMet ? "current" : "locked",
          reason: unlockDone
            ? "Question-paper key is revealed."
            : session.isUnlocked
              ? "Waiting for this browser's copy of the question-paper key to be revealed."
              : approvalsMet
                ? timeReached
                  ? "Ready -- threshold met and the scheduled start has passed."
                  : "Threshold met -- waiting for the scheduled start time."
                : "Waiting for enough signer approvals first.",
          primary: {
            label: session.isUnlocked ? "Reveal question-paper key" : "Unlock test",
            onClick: handleUnlock,
            disabled: busy || !connected || unlockDone,
          },
        },
        {
          key: "end",
          title: endDone ? "Reveal answer key" : "End examination",
          state: answerKeyRevealDone
            ? "done"
            : endDone || (status === "unlocked" && secondsLeftInExam !== null && secondsLeftInExam <= 0)
              ? "current"
              : "locked",
          reason: answerKeyRevealDone
            ? "Answer key is revealed."
            : endDone
              ? "Waiting for this browser's copy of the answer key to be revealed."
              : status !== "unlocked"
                ? "Available once the test is unlocked."
                : secondsLeftInExam !== null && secondsLeftInExam > 0
                  ? `Available once the exam window ends (${formatDuration(secondsLeftInExam)} left).`
                  : "Exam window has elapsed -- ready to end.",
          primary: {
            label: endDone ? "Reveal answer key" : "End examination",
            onClick: handleEndTest,
            disabled:
              busy ||
              !connected ||
              answerKeyRevealDone ||
              (!endDone && (status !== "unlocked" || secondsLeftInExam === null || secondsLeftInExam > 0)),
          },
        },
        {
          key: "finalize",
          title: "Finalize results",
          state: finalizeDone ? "done" : status === "ended" || status === "completed" ? "current" : "locked",
          reason: finalizeDone
            ? "All registered students have been scored and certified."
            : status === "ended" || status === "completed"
              ? `${roster.length} student${roster.length === 1 ? "" : "s"} registered -- reveals the answer key, scores submissions, and issues certificates.`
              : "Available once the examination has ended.",
          primary: {
            label: `Finalize (${roster.length} registered)`,
            onClick: handleFinalizeAll,
            disabled: busy || !connected || finalizeDone || !(status === "ended" || status === "completed"),
          },
        },
      ]
    : [];

  const currentStep = steps.find((s) => s.state === "current");

  return (
    <>
      <section className="card">
        <div className="session-header-row">
          <h2 style={{ marginBottom: 4 }}>{session?.name || "Test dashboard"}</h2>
          {status && (
            <Badge tone={finalizeDone ? "success" : statusTone(status)}>
              {finalizeDone ? "completed" : status === "completed" ? "key revealed" : status}
            </Badge>
          )}
        </div>
        <div className="session-id-row">
          <span className="mono">{shorten(sessionPda.toBase58())}</span>
          <button type="button" className="copy-btn" onClick={handleCopyPda}>
            {copied ? "Copied" : "Copy"}
          </button>
        </div>

        {session && currentStep && (
          <div className="action-current">
            <div className="action-current-head">
              <Badge tone="accent">Next required action</Badge>
            </div>
            <h3 style={{ marginBottom: 4 }}>{currentStep.title}</h3>
            <p className="hint" style={{ marginBottom: 14 }}>
              {currentStep.reason}
            </p>
            <button disabled={currentStep.primary.disabled} onClick={currentStep.primary.onClick}>
              {currentStep.primary.label}
            </button>
          </div>
        )}

        {session && !currentStep && !finalizeDone && (
          <div className="action-current">
            <div className="action-current-head">
              <Badge tone="neutral">In progress</Badge>
            </div>
            <h3 style={{ marginBottom: 4 }}>Exam window is open</h3>
            <p className="hint" style={{ marginBottom: 0 }}>
              Students can take the test until the window closes
              {secondsLeftInExam !== null && secondsLeftInExam > 0
                ? ` (${formatDuration(secondsLeftInExam)} left)`
                : ""}
              . Come back once it ends to close out the examination.
            </p>
          </div>
        )}

        {session && !currentStep && finalizeDone && (
          <div className="action-current">
            <div className="action-current-head">
              <Badge tone="success">All done</Badge>
            </div>
            <h3 style={{ marginBottom: 4 }}>Nothing left to do</h3>
            <p className="hint" style={{ marginBottom: 0 }}>
              Every lifecycle step is complete, and results are finalized for all registered students.
            </p>
          </div>
        )}

        {session ? (
          <Stepper steps={LIFECYCLE_STEPS} activeIndex={stepIndex} />
        ) : (
          <p className="hint">loading (or this test doesn't exist)...</p>
        )}

        <div className="hero-stats">
          <div className="hero-stat">
            <span className="hero-stat-value">{session ? roster.length : <Skeleton width={48} height={30} />}</span>
            <span className="hero-stat-label">Registered</span>
          </div>
          <div className="hero-stat">
            <span className="hero-stat-value">
              {stats ? stats.submitted : session ? <Skeleton width={48} height={30} /> : "-"}
            </span>
            {/* "Submitted" means locked in for good (CandidateSubmission.locked,
                set only by the student's final Submit) -- NOT the same as having
                a submission account at all, which is created the moment a
                student auto-saves their very first draft answer. Conflating the
                two used to show e.g. "4 submitted" for 4 students who had only
                started, well before any of them had actually finished. */}
            <span className="hero-stat-label">
              Submitted{stats && stats.inProgress > 0 ? ` (+${stats.inProgress} in progress)` : ""}
            </span>
          </div>
          <div className="hero-stat">
            <span className="hero-stat-value">{session ? `${approvalsCount}/${session.threshold}` : "-"}</span>
            <span className="hero-stat-label">Approvals</span>
          </div>
          <div className="hero-stat">
            <span className="hero-stat-value">
              {session && secondsUntilStart !== null && secondsUntilStart > 0
                ? formatDuration(secondsUntilStart)
                : session?.isUnlocked && secondsLeftInExam !== null
                  ? formatDuration(Math.max(secondsLeftInExam, 0))
                  : "--:--"}
            </span>
            <span className="hero-stat-label">
              {session && secondsUntilStart !== null && secondsUntilStart > 0 ? "Starts in" : "Exam window left"}
            </span>
          </div>
        </div>

        {session && (
          <div className="approval-progress-grid">
            <div>
              <div className="approval-progress-subhead">
                <span>Question-paper key</span>
                <Badge tone={session.contentKeyRevealed ? "success" : "neutral"}>
                  {session.contentKeyRevealed ? "Revealed" : "Encrypted"}
                </Badge>
              </div>
              <ApprovalProgress
                label="Unlock approvals"
                signers={session.signers}
                approvals={session.approvals}
                threshold={session.threshold}
                connectedPubkey={publicKey}
              />
            </div>
            {(status === "ended" || status === "completed") && (
              <div>
                <div className="approval-progress-subhead">
                  <span>Answer key</span>
                  <Badge tone={session.keyRevealed ? "success" : "neutral"}>
                    {session.keyRevealed ? "Revealed" : "Encrypted"}
                  </Badge>
                </div>
                <p className="hint" style={{ margin: 0 }}>
                  Revealed by the test authority alone -- no signer approvals needed for this step.
                </p>
              </div>
            )}
          </div>
        )}

        {session && (
          <>
            <ul className="action-step-list">
              {steps
                .filter((s) => !currentStep || s.key !== currentStep.key)
                .map((s) => (
                  <li key={s.key} className={`action-step action-step-${s.state}`}>
                    <div className="action-step-info">
                      <Badge tone={s.state === "done" ? "success" : s.state === "locked" ? "neutral" : "accent"}>
                        {s.state === "done" ? "Done" : s.state === "locked" ? "Locked" : "Current"}
                      </Badge>
                      <div>
                        <p className="action-step-title">{s.title}</p>
                        <p className="hint">{s.reason}</p>
                      </div>
                    </div>
                    {s.state !== "done" && (
                      <button type="button" disabled={s.primary.disabled} onClick={s.primary.onClick}>
                        {s.primary.label}
                      </button>
                    )}
                  </li>
                ))}
            </ul>
          </>
        )}
      </section>

      {rosterLoaded && roster.length === 0 && (
        <section className="card">
          <EmptyState
            icon="users"
            title="No students registered yet"
            description="Share the registration link to start accepting candidates."
            action={<Link to={`${base}/register`}>Register students</Link>}
          />
        </section>
      )}

      <TransactionModal
        open={modal !== null}
        onClose={closeModal}
        title={modal?.title ?? ""}
        summary={modal?.summary ?? []}
        phase={modal?.phase ?? null}
        onRetry={modal?.retry}
      />
    </>
  );
}
