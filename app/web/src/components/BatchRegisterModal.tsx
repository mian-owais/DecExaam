import { useState } from "react";
import Modal from "./Modal";
import Badge from "./Badge";
import { describeError, parseSessionId, type BatchProgress } from "../chain";
import { useWallet } from "../evm/wallet";
import { isLocalDev } from "../localDev";
import { runRegistrationBatch, STUDENTS_PER_TX_ESTIMATE } from "../registrationBatch";
import { listRegistrations } from "../rollNumber";
import { useEnsureTeacherSession } from "../teacherAuth";
import {
  batchRegister,
  prepareRegister,
  type BatchRegisterResult,
  type PreparedRegistration,
} from "../testListingApi";
import type { TeacherRequestRow } from "../testListingApi";

type Props = {
  open: boolean;
  onClose: () => void;
  /** The test's session id (`0x` + 64 hex). The prop keeps its old name. */
  testPda: string;
  items: TeacherRequestRow[];
  onRemove: (requestId: string) => void;
  onDone: () => void;
};

type Step = "review" | "working" | "done";

export default function BatchRegisterModal({ open, onClose, testPda, items, onRemove, onDone }: Props) {
  const { signer } = useWallet();
  const ensureTeacherSession = useEnsureTeacherSession();
  const [step, setStep] = useState<Step>("review");
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<BatchRegisterResult[]>([]);
  const [progress, setProgress] = useState<BatchProgress | null>(null);

  const handleClose = () => {
    if (step === "working") return;
    setStep("review");
    setError(null);
    setResults([]);
    setProgress(null);
    onClose();
  };

  const handleConfirm = async () => {
    if (!signer) {
      setError("connect a wallet first");
      return;
    }
    const sessionId = parseSessionId(testPda);
    if (!sessionId) {
      setError("that's not a valid test id");
      return;
    }
    setStep("working");
    setError(null);
    try {
      let prepared: PreparedRegistration[];
      try {
        ({ items: prepared } = await prepareRegister(sessionId, items.map((i) => i.id)));
      } catch (err) {
        // A local dev build has no API to assign roll numbers, so they are
        // taken off the end of the on-chain roster instead. Everywhere
        // else the server's answer is required.
        if (!isLocalDev) throw err;
        const roster = await listRegistrations(sessionId);
        const next = roster.length > 0 ? Math.max(...roster.map((r) => r.rollNumber)) + 1 : 1;
        prepared = items.map((it, i) => ({
          requestId: it.id,
          studentId: it.studentId,
          fullName: it.fullName,
          rollNumber: next + i,
        }));
      }

      // The server assigns the roll numbers here (prepareRegister), so they
      // go in as explicit rolls and the shared pipeline keeps them. Routed
      // through runRegistrationBatch rather than building instructions
      // locally: this used to be a second copy of the registration logic,
      // and a second copy is where a rule gets forgotten -- the exam code
      // must be generated and stored BEFORE the chain is touched, and each
      // student's wallet funded for this exam's size. One pipeline means
      // those rules exist once.
      const outcome = await runRegistrationBatch(
        signer,
        sessionId,
        prepared.map((p) => ({ name: p.fullName, rollNumber: p.rollNumber })),
        (p) => {
          // The batch reports `null` when it finishes; there is then nothing
          // to show, and the `finally` below clears the bar regardless.
          if (p?.batch) setProgress(p.batch);
        },
        undefined,
        ensureTeacherSession
      );

      // The chain decides who landed, not the send layer: the batch
      // reconciles against the roster itself, so a chunk reported
      // `unknown` that did land is in `landed`. Previously any failure here
      // skipped batchRegister entirely, leaving students registered
      // on-chain but still `pending` in Postgres forever.
      //
      // `alreadyRegistered` counts as done too: a retry after a partial
      // failure finds some of these on-chain already, and they still need
      // their request marked Registered.
      const registeredRolls = new Set([
        ...outcome.landed.map((c) => c.rollNumber),
        ...outcome.alreadyRegistered.map((c) => c.rollNumber),
      ]);
      const landed = prepared
        .filter((p) => registeredRolls.has(p.rollNumber))
        .map((p) => ({
          requestId: p.requestId,
          rollNumber: p.rollNumber,
          // The server field keeps its old name; the value is the hash of
          // the transaction that registered this student.
          txSignature: outcome.txHashByRoll.get(p.rollNumber),
        }));

      if (landed.length > 0) {
        try {
          const { results: batchResults } = await batchRegister(
            sessionId,
            landed,
            outcome.sendResult?.txHashes[0] ?? ""
          );
          setResults(batchResults);
        } catch (err) {
          // No API locally to mark the requests Registered; the on-chain
          // registration above is the whole of it there.
          if (!isLocalDev) throw err;
          setResults(landed.map((l) => ({ requestId: l.requestId, ok: true })));
        }
      } else {
        setResults([]);
      }

      const missed = prepared.length - landed.length;
      if (missed > 0) {
        setError(
          `${landed.length} of ${prepared.length} registered. ${missed} did not land -- close this and try those again; ` +
            `anyone already registered is skipped automatically. ` +
            `(${describeError(outcome.sendResult?.chunkOutcomes.find((o) => o.status !== "landed")?.error)})`
        );
      }
      setStep("done");
      onDone();
    } catch (err) {
      setError(describeError(err));
      setStep("review");
    } finally {
      setProgress(null);
    }
  };

  return (
    <Modal open={open} onClose={handleClose} title="Register selected students" dismissible={step !== "working"}>
      {step !== "done" && (
        <>
          <p className="hint">
            Review the students below before confirming. Your connected wallet funds each student's exam wallet
            (same as direct registration) and pays the gas, and each request is marked Registered. Each on-chain
            transaction registers up to {STUDENTS_PER_TX_ESTIMATE} students and needs its own wallet approval, so a
            large batch asks you to approve several times.
          </p>
          <div className="table-scroll">
            <table>
              <tbody>
                {items.map((it) => (
                  <tr key={it.id}>
                    <td>{it.fullName}</td>
                    <td className="hint">{it.guardianName}</td>
                    <td className="mono">{it.idNumberMasked}</td>
                    <td className="hint">{it.countryResidence}</td>
                    <td className="hint">{it.email}</td>
                    <td>
                      <button type="button" disabled={step === "working"} onClick={() => onRemove(it.id)}>
                        remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {error && <p className="hint error">{error}</p>}
          {progress && (
            <div className="batch-progress" role="status" aria-live="polite">
              <p style={{ margin: 0 }}>
                {progress.phase === "signing"
                  ? progress.totalChunks === 1
                    ? "Approve the transaction in your wallet."
                    : `Approve transaction ${Math.min(progress.sent + 1, progress.totalChunks)} of ${progress.totalChunks} in your wallet.`
                  : `Registered ${progress.landedItems} of ${progress.totalItems} students -- ${progress.landed} of ${progress.totalChunks} transactions confirmed.`}
              </p>
              {progress.totalChunks > 0 && (progress.phase !== "signing" || progress.sent > 0) && (
                <div className="batch-progress-track" aria-hidden="true">
                  <div
                    className="batch-progress-fill"
                    style={{ width: `${Math.round(((progress.landed + progress.failed) / progress.totalChunks) * 100)}%` }}
                  />
                </div>
              )}
            </div>
          )}
          <div className="row wrap" style={{ marginTop: 12 }}>
            <button onClick={handleConfirm} disabled={step === "working" || items.length === 0}>
              {step === "working" ? "Registering..." : `Confirm registration (${items.length})`}
            </button>
            <button type="button" onClick={handleClose} disabled={step === "working"}>
              Cancel
            </button>
          </div>
        </>
      )}

      {step === "done" && (
        <>
          <div className="table-scroll">
            <table>
              <tbody>
                {results.map((r) => {
                  const item = items.find((it) => it.id === r.requestId);
                  return (
                    <tr key={r.requestId}>
                      <td>{item?.fullName ?? r.requestId}</td>
                      <td>
                        <Badge tone={r.ok ? "success" : "danger"}>{r.ok ? "Registered" : "Failed"}</Badge>
                      </td>
                      <td className="hint error">{r.error ?? ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="row wrap" style={{ marginTop: 12 }}>
            <button onClick={handleClose}>Close</button>
          </div>
        </>
      )}
    </Modal>
  );
}
