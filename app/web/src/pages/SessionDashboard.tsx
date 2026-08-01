import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import type { Program } from "@coral-xyz/anchor";
import type { Decexam } from "../../../../target/types/decexam";
import { useAnchorWallet, useWallet } from "@solana/wallet-adapter-react";
import WalletCard from "../components/WalletCard";
import Badge from "../components/Badge";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { TileGrid, TileLink } from "../components/Tile";
import Stepper from "../components/Stepper";
import Tabs from "../components/Tabs";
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
  const { session, now } = useTestSessionState(sessionPda, null);
  const { log } = useLog();
  const [busy, setBusy] = useState(false);
  const [scoreRoll, setScoreRoll] = useState("");
  const [rawPubkeyTarget, setRawPubkeyTarget] = useState("");
  const [roster, setRoster] = useState<StudentRegistrationAccount[]>([]);
  const [actionTab, setActionTab] = useState("unlock");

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

  const handleReveal = () =>
    run(async () => {
      const { program } = requireProgram();
      if (!sessionPda) throw new Error("invalid session");
      const saved = loadAnswerKey(sessionPda);
      if (!saved) throw new Error("answer key only known in the browser that created this session");

      const table = saved.answerKey.map((entry) => ({
        accepted: canonicalizeAnswerKeyEntry(entry).map((v) => Buffer.from(v)),
      }));
      const salt = Array.from(saved.salt);

      for (let start = 0; start < table.length; start += REVEAL_CHUNK_SIZE) {
        const chunk = table.slice(start, start + REVEAL_CHUNK_SIZE);
        await program.methods
          .revealAnswerKey(start, chunk, salt)
          .accounts({ testSession: sessionPda })
          .rpc();
      }
    }, "answer key revealed");

  const scoreCandidate = async (program: Program<Decexam>, candidate: PublicKey) => {
    if (!sessionPda) throw new Error("invalid session");
    const subPda = submissionPda(sessionPda, candidate);
    // accountsPartial (not accounts): the generated types assume
    // `testSession` is always auto-resolvable via its "relations" link to
    // `submission`, but that resolution isn't reliable at runtime here
    // ("Reached maximum depth for account resolution") -- so it has to be
    // supplied explicitly, which the stricter `accounts()` typing forbids.
    await program.methods
      .scoreSubmission()
      .accountsPartial({ testSession: sessionPda, submission: subPda })
      .rpc();
  };

  const handleScoreRoll = () =>
    run(async () => {
      const { program } = requireProgram();
      if (!sessionPda) throw new Error("invalid session");
      const roll = parseInt(scoreRoll, 10);
      if (!Number.isFinite(roll) || roll < 1) throw new Error("enter a valid roll number");
      const candidate = await deriveStudentKeypair(sessionPda, roll);
      await scoreCandidate(program, candidate.publicKey);
    }, `scored roll number ${scoreRoll}`);

  const handleScoreRawPubkey = () =>
    run(async () => {
      const { program } = requireProgram();
      const target = new PublicKey(rawPubkeyTarget);
      await scoreCandidate(program, target);
    }, `scored ${rawPubkeyTarget.slice(0, 6)}..`);

  const handleScoreAllRegistered = async () => {
    setBusy(true);
    try {
      const { program, wallet } = requireProgram();
      if (!sessionPda) throw new Error("invalid session");

      const candidates = await Promise.all(
        roster.map(async (entry) => {
          const kp = await deriveStudentKeypair(sessionPda, entry.rollNumber);
          return { rollNumber: entry.rollNumber, submission: submissionPda(sessionPda, kp.publicKey) };
        })
      );

      // Pre-check who actually has an unscored submission: a Solana
      // transaction is all-or-nothing, so if we blindly batched every
      // registered student, one with no submission (or already scored)
      // would revert the whole batch instead of just being skipped.
      const existing = await readOnlyProgram.account.candidateSubmission.fetchMultiple(
        candidates.map((c) => c.submission)
      );
      const scorable = candidates.filter((_, i) => existing[i] && !(existing[i] as { scored: boolean }).scored);

      if (scorable.length === 0) {
        log("nothing to score -- no unscored submissions among registered students");
        return;
      }

      const instructions = await Promise.all(
        scorable.map((c) =>
          program.methods
            .scoreSubmission()
            .accountsPartial({ testSession: sessionPda, submission: c.submission })
            .instruction()
        )
      );
      const batches = await sendInBatches(wallet, instructions);
      log(
        `scored ${scorable.length} of ${roster.length} registered students in ${batches} signature${batches === 1 ? "" : "s"} (${roster.length - scorable.length} skipped: no submission or already scored)`
      );
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleIssueCertificatesAllRegistered = async () => {
    setBusy(true);
    try {
      const { program, wallet } = requireProgram();
      if (!sessionPda) throw new Error("invalid session");

      const candidates = await Promise.all(
        roster.map(async (entry) => {
          const kp = await deriveStudentKeypair(sessionPda, entry.rollNumber);
          return {
            rollNumber: entry.rollNumber,
            candidate: kp.publicKey,
            submission: submissionPda(sessionPda, kp.publicKey),
            certificate: certificatePda(sessionPda, kp.publicKey),
          };
        })
      );

      // Pre-check who's scored and doesn't already have a certificate: a
      // Solana transaction is all-or-nothing, so blindly batching every
      // registered student would let one unscored/already-issued entry
      // revert the whole batch instead of just being skipped.
      const [submissions, certificates] = await Promise.all([
        readOnlyProgram.account.candidateSubmission.fetchMultiple(candidates.map((c) => c.submission)),
        readOnlyProgram.account.certificate.fetchMultiple(candidates.map((c) => c.certificate)),
      ]);
      const issuable = candidates.filter(
        (_, i) => submissions[i] && (submissions[i] as { scored: boolean }).scored && !certificates[i]
      );

      if (issuable.length === 0) {
        log("nothing to issue -- no scored, uncertified submissions among registered students");
        return;
      }

      const instructions = await Promise.all(
        issuable.map((c) =>
          program.methods
            .issueCertificate()
            .accountsPartial({ testSession: sessionPda, submission: c.submission, certificate: c.certificate })
            .instruction()
        )
      );
      const batches = await sendInBatches(wallet, instructions);
      log(
        `issued ${issuable.length} of ${roster.length} certificates in ${batches} signature${batches === 1 ? "" : "s"} (${roster.length - issuable.length} skipped: unscored or already issued)`
      );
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
      <WalletCard />

      <section className="card">
        <h2>Session dashboard</h2>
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

        <Tabs
          tabs={[
            { key: "unlock", label: "Unlock & lifecycle" },
            { key: "score", label: "Scoring" },
            { key: "certs", label: "Certificates" },
          ]}
          active={actionTab}
          onChange={setActionTab}
        />

        {actionTab === "unlock" && (
          <div className="tab-panel">
            <div className="row wrap">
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
              <button disabled={busy || !connected || status !== "ended"} onClick={handleReveal}>
                Reveal answer key
              </button>
            </div>
          </div>
        )}

        {actionTab === "score" && (
          <div className="tab-panel">
            <div className="row wrap">
              <span>Score by roll number:</span>
              <input
                value={scoreRoll}
                onChange={(e) => setScoreRoll(e.target.value)}
                placeholder="roll number"
                type="number"
                min={1}
              />
              <button disabled={busy || !connected || !session?.keyRevealed || !scoreRoll} onClick={handleScoreRoll}>
                Score
              </button>
              <button
                disabled={busy || !connected || !session?.keyRevealed || roster.length === 0}
                onClick={handleScoreAllRegistered}
              >
                Score all registered ({roster.length})
              </button>
            </div>
            <details style={{ marginTop: 12 }}>
              <summary className="hint">Or score by raw candidate pubkey</summary>
              <div className="row" style={{ marginTop: 6 }}>
                <input
                  value={rawPubkeyTarget}
                  onChange={(e) => setRawPubkeyTarget(e.target.value)}
                  placeholder="candidate pubkey"
                />
                <button
                  disabled={busy || !connected || !session?.keyRevealed || !rawPubkeyTarget}
                  onClick={handleScoreRawPubkey}
                >
                  Score
                </button>
              </div>
            </details>
          </div>
        )}

        {actionTab === "certs" && (
          <div className="tab-panel">
            <div className="row wrap">
              <button
                disabled={busy || !connected || !session?.keyRevealed || roster.length === 0}
                onClick={handleIssueCertificatesAllRegistered}
              >
                Issue certificates ({roster.length})
              </button>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
