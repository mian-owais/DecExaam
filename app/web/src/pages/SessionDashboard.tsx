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
import { loadPaperKey } from "../paperKeyStore";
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
    try {
      const { program, publicKey, wallet } = requireProgram();
      if (!sessionPda) throw new Error("invalid session");
      if (!session) throw new Error("session not loaded");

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
        log(
          session.isUnlocked
            ? "nothing to do -- question-paper key already revealed, or this browser doesn't hold it"
            : "nothing to do"
        );
        return;
      }

      await sendInBatches(wallet, instructions);
      log(
        !session.isUnlocked
          ? paperKey
            ? "session unlocked and question-paper key revealed"
            : "session unlocked"
          : "question-paper key revealed"
      );
      refresh();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleEndTest = () =>
    run(async () => {
      const { program } = requireProgram();
      if (!sessionPda) throw new Error("invalid session");
      await program.methods.endTest().accounts({ testSession: sessionPda }).rpc();
    }, "test ended");

  // Combines approve_reveal (if useful) + reveal + score + certify into one
  // batched wallet approval, instead of up to four separate ones. Safe to
  // pack in this order because Solana executes instructions within (and
  // across, since sendInBatches awaits each transaction before sending the
  // next) a batch strictly in sequence -- reveal_answer_key's
  // `reveal_approvals.len() >= threshold` check sees this wallet's own
  // approve_reveal from earlier in the very same transaction, the same way
  // score_submission's `key_revealed` check and issue_certificate's
  // `submission.scored` check see the mutations just before them.
  //
  // This is also the *only* UI entry point for approve_reveal -- there's no
  // separate button. A co-signer who isn't the session authority can't
  // reveal/score/certify anyway (those are authority-gated), so for them
  // this just casts their approval and stops; the authority finishes the
  // job with their own click once threshold is met. Re-runnable: every
  // step is skipped if already done, so retrying after a partial failure
  // (or a still-short approval threshold) just picks up where it left off.
  const handleFinalizeAll = async () => {
    setBusy(true);
    try {
      const { program, publicKey, wallet } = requireProgram();
      if (!sessionPda) throw new Error("invalid session");
      if (!session) throw new Error("session not loaded");

      const instructions: TransactionInstruction[] = [];
      const willReveal = !session.keyRevealed;
      const isAuthority = session.authority.equals(publicKey);

      if (willReveal) {
        const isSigner = session.signers.some((s) => s.equals(publicKey));
        const alreadyApprovedReveal = session.revealApprovals.some((a) => a.equals(publicKey));
        let projectedApprovals = session.revealApprovals.length;

        if (isSigner && !alreadyApprovedReveal) {
          instructions.push(
            await program.methods.approveReveal().accounts({ signer: publicKey, testSession: sessionPda }).instruction()
          );
          projectedApprovals += 1;
        }

        // Only the authority can actually submit reveal_answer_key (and
        // score/certify after it), regardless of who's approved -- so a
        // non-authority signer stops here even if their own approval just
        // crossed the threshold; the authority finishes it from their end.
        if (!isAuthority || projectedApprovals < session.threshold) {
          if (instructions.length > 0) {
            await sendInBatches(wallet, instructions);
            log(
              `approved reveal as connected wallet (${projectedApprovals}/${session.threshold})` +
                (isAuthority
                  ? " -- ask more signers to approve, then Finalize again"
                  : " -- the session authority will finish finalizing once threshold is met")
            );
            refresh();
          } else if (!isAuthority && !isSigner) {
            log("connected wallet is neither the session authority nor a configured signer -- nothing to do here");
          } else {
            log(
              `not enough reveal approvals yet (${session.revealApprovals.length}/${session.threshold}) -- ` +
                "connect an authorized signer wallet and click Finalize to add its approval"
            );
          }
          return;
        }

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
              <KeyValueRow label="Reveal approvals">
                {session.revealApprovals.length} / {session.threshold}
              </KeyValueRow>
              <KeyValueRow label="Question-paper key revealed">
                <Badge tone={session.contentKeyRevealed ? "success" : "neutral"}>
                  {String(session.contentKeyRevealed)}
                </Badge>
              </KeyValueRow>
              <KeyValueRow label="Answer key revealed">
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
        <TileLink to={`${base}/audit`} icon="activity" title="Audit log" description="On-chain event history" />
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
          <button
            disabled={busy || !connected || (!!session?.isUnlocked && !!session?.contentKeyRevealed)}
            onClick={handleUnlock}
          >
            {session?.isUnlocked ? "Reveal question-paper key" : "Unlock session"}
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
            disabled={busy || !connected || !(status === "ended" || status === "completed")}
            onClick={handleFinalizeAll}
          >
            Finalize ({roster.length} registered)
          </button>
        </div>
        <p className="hint" style={{ marginTop: 12 }}>
          Every action here batches as much as it safely can into a single wallet approval. "Unlock session" also
          reveals the question-paper key in the same transaction when the connected wallet is the authority and
          this is the browser that created the session -- it relabels to "Reveal question-paper key" afterward, as
          a fallback for whenever that didn't happen automatically (e.g. someone else's wallet triggered the
          unlock). "Finalize" similarly casts the connected wallet's own reveal approval first if it's one of the
          configured signers and hasn't approved yet, then -- once threshold approvals and the authority's own
          wallet are both in play -- reveals the answer key, scores every registered student who submitted, and
          issues their certificates. A co-signer's wallet that isn't the authority can click Finalize too; it'll
          just cast that signer's approval and stop there, leaving the rest for the authority. Everything here is
          safe to re-run: anything already done is skipped, so a partial failure (or a still-short approval
          threshold) just picks up where it left off.
        </p>
      </section>
    </>
  );
}
