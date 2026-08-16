import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { useAnchorWallet, useWallet } from "@solana/wallet-adapter-react";
import Badge from "../components/Badge";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { TileGrid, TileLink } from "../components/Tile";
import Stepper from "../components/Stepper";
import { useTestSessionState } from "../hooks";
import { useLog } from "../log";
import { loadAnswerKey } from "../answerKeyStore";
import { saveRecentSession } from "../recentSession";
import { canonicalizeAnswerKeyEntry } from "../answerKey";
import { deriveStudentKeypair, listRegistrations, type StudentRegistrationAccount } from "../rollNumber";
import {
  certificatePda,
  describeError,
  programFor,
  readOnlyProgram,
  sendInBatches,
  statusLabel,
  submissionPda,
} from "../solana";

const REVEAL_CHUNK_SIZE = 10;

const LIFECYCLE_STEPS = [
  { key: "created", label: "Created" },
  { key: "unlocked", label: "Unlocked" },
  { key: "ended", label: "Ended" },
  { key: "completed", label: "Completed" },
];

export default function SessionDashboard() {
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
  const { log } = useLog();
  const [busy, setBusy] = useState(false);
  const [roster, setRoster] = useState<StudentRegistrationAccount[]>([]);

  useEffect(() => {
    if (sessionPda) saveRecentSession(sessionPda.toBase58());
  }, [sessionPda]);

  const refreshRoster = useCallback(() => {
    if (!sessionPda) return;
    listRegistrations(sessionPda)
      .then(setRoster)
      .catch((err) => log(`failed to load roster: ${describeError(err)}`));
  }, [sessionPda, log]);

  useEffect(() => {
    refreshRoster();
  }, [refreshRoster]);

  const run = async (action: () => Promise<void>, okMsg: string) => {
    setBusy(true);
    try {
      await action();
      log(okMsg);
      // Otherwise the dashboard only reflects this until the next 2s poll
      // tick happens to land -- reads as a stuck/non-updating button
      // (e.g. Finalize staying disabled right after End test) unless the
      // page is manually reloaded.
      refresh();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const requireProgram = () => {
    if (!anchorWallet || !publicKey) throw new Error("connect a wallet first");
    return { program: programFor(anchorWallet), publicKey, wallet: anchorWallet };
  };

  const handleApprove = () =>
    run(async () => {
      const { program, publicKey } = requireProgram();
      if (!sessionPda) throw new Error("invalid session");
      await program.methods.approveUnlock().accounts({ signer: publicKey, testSession: sessionPda }).rpc();
    }, "approved as connected wallet");

  const handleUnlock = () =>
    run(async () => {
      const { program } = requireProgram();
      if (!sessionPda) throw new Error("invalid session");
      await program.methods.unlockSession().accounts({ testSession: sessionPda }).rpc();
    }, "session unlocked");

  const handleEndTest = () =>
    run(async () => {
      const { program } = requireProgram();
      if (!sessionPda) throw new Error("invalid session");
      await program.methods.endTest().accounts({ testSession: sessionPda }).rpc();
    }, "test ended");

  // Combines reveal + score + certify into one batched wallet approval,
  // instead of three separate ones. Safe to pack in this order because
  // Solana executes instructions within (and across, since sendInBatches
  // awaits each transaction before sending the next) a batch strictly in
  // sequence -- score_submission's `key_revealed` check and
  // issue_certificate's `submission.scored` check both see the mutation
  // from the instruction just before them, even when that's earlier in the
  // very same transaction. Re-runnable: every step is skipped if already
  // done, so retrying after a partial failure only sends what's left.
  const handleFinalizeAll = async () => {
    setBusy(true);
    try {
      const { program, wallet } = requireProgram();
      if (!sessionPda) throw new Error("invalid session");
      if (!session) throw new Error("session not loaded");

      const instructions: TransactionInstruction[] = [];
      const willReveal = !session.keyRevealed;

      if (willReveal) {
        const saved = loadAnswerKey(sessionPda);
        if (!saved) throw new Error("answer key only known in the browser that created this session");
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

      const candidates = await Promise.all(
        roster.map(async (entry) => {
          const kp = await deriveStudentKeypair(sessionPda, entry.rollNumber);
          return {
            rollNumber: entry.rollNumber,
            submission: submissionPda(sessionPda, kp.publicKey),
            certificate: certificatePda(sessionPda, kp.publicKey),
          };
        })
      );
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
        log("nothing to finalize -- answer key already revealed and every registered student already certified");
        return;
      }

      const batches = await sendInBatches(wallet, instructions);
      log(
        `finalized in ${batches} signature${batches === 1 ? "" : "s"}: ` +
          `${willReveal ? "answer key revealed, " : ""}${scoredCount} scored, ${issuedCount} certificate${issuedCount === 1 ? "" : "s"} issued`
      );
      refresh();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Session dashboard</h2>
        <p className="hint error">that's not a valid session pubkey</p>
      </section>
    );
  }

  const status = session ? statusLabel(session.status) : null;
  const approvalsCount = session?.approvals.length ?? 0;
  const startTimeNum = session ? session.startTime.toNumber() : null;
  const durationNum = session ? session.durationSeconds.toNumber() : null;
  const secondsUntilStart = startTimeNum !== null && now !== null ? startTimeNum - now : null;
  const secondsLeftInExam =
    startTimeNum !== null && durationNum !== null && now !== null
      ? startTimeNum + durationNum - now
      : null;
  const stepIndex = Math.max(
    LIFECYCLE_STEPS.findIndex((s) => s.key === status),
    0
  );
  const base = `/session/${sessionPda.toBase58()}`;

  return (
    <>
      <section className="card">
        <h2>{session?.name || "Session dashboard"}</h2>
        <p className="mono">{sessionPda.toBase58()}</p>
        {session ? (
          <>
            <Stepper steps={LIFECYCLE_STEPS} activeIndex={stepIndex} />
            <KeyValueList>
              <KeyValueRow label="Approvals">
                {approvalsCount} / {session.threshold}
              </KeyValueRow>
              <KeyValueRow label="Questions">{session.questionCount}</KeyValueRow>
              {secondsUntilStart !== null && secondsUntilStart > 0 && (
                <KeyValueRow label="Starts in">{secondsUntilStart}s</KeyValueRow>
              )}
              {session.isUnlocked && secondsLeftInExam !== null && (
                <KeyValueRow label="Exam window">{Math.max(secondsLeftInExam, 0)}s left</KeyValueRow>
              )}
              <KeyValueRow label="Key revealed">
                <Badge tone={session.keyRevealed ? "success" : "neutral"}>{String(session.keyRevealed)}</Badge>
              </KeyValueRow>
            </KeyValueList>
          </>
        ) : (
          <p>loading (or this session doesn't exist)...</p>
        )}
      </section>

      <TileGrid>
        <TileLink to={`${base}/register`} icon="users" title="Register students" description="Allot roll numbers" />
        <TileLink to={`${base}/take`} icon="edit" title="Student view" description="Take the test" />
        <TileLink to={`${base}/results`} icon="bar" title="Results" description="Scores + key verification" />
        <TileLink to={`${base}/certificate`} icon="award" title="Certificate" description="Completion record" />
      </TileGrid>

      <section className="card">
        <h2>Actions (as your connected wallet)</h2>
        <p className="hint">
          Different roles need different wallets connected -- disconnect and switch accounts/extensions between
          steps if you're testing a multi-party approval.
        </p>

        <div className="row wrap action-row">
          <button disabled={busy || !connected || !!session?.isUnlocked} onClick={handleApprove}>
            Approve unlock
          </button>
          <button disabled={busy || !connected || !!session?.isUnlocked} onClick={handleUnlock}>
            Unlock session
          </button>
          <button
            disabled={
              busy || !connected || status !== "unlocked" || secondsLeftInExam === null || secondsLeftInExam > 0
            }
            onClick={handleEndTest}
          >
            End test
          </button>
          <button
            disabled={busy || !connected || !(status === "ended" || status === "completed") || roster.length === 0}
            onClick={handleFinalizeAll}
          >
            Finalize ({roster.length} registered)
          </button>
        </div>
        <p className="hint" style={{ marginTop: 12 }}>
          Finalize reveals the answer key (if not already revealed), scores every registered student who submitted,
          and issues their certificates -- all batched into as few signatures as possible. Safe to re-run: anything
          already done is skipped, so a partial failure just picks up where it left off.
        </p>
      </section>
    </>
  );
}
