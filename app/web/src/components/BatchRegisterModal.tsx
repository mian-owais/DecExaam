import { useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useAnchorWallet } from "@solana/wallet-adapter-react";
import Modal from "./Modal";
import Badge from "./Badge";
import { describeError, type BatchProgress } from "../solana";
import { runRegistrationBatch } from "../registrationBatch";
import { useEnsureTeacherSession } from "../teacherAuth";
import { batchRegister, prepareRegister, type BatchRegisterResult } from "../testListingApi";
import type { TeacherRequestRow } from "../testListingApi";

type Props = {
  open: boolean;
  onClose: () => void;
  testPda: string;
  items: TeacherRequestRow[];
  onRemove: (requestId: string) => void;
  onDone: () => void;
};

type Step = "review" | "working" | "done";

export default function BatchRegisterModal({ open, onClose, testPda, items, onRemove, onDone }: Props) {
  const anchorWallet = useAnchorWallet();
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
    if (!anchorWallet) {
      setError("connect a wallet first");
      return;
    }
    setStep("working");
    setError(null);
    try {
      const sessionPda = new PublicKey(testPda);
      const { items: prepared } = await prepareRegister(testPda, items.map((i) => i.id));

      // The server assigns the roll numbers here (prepareRegister), so they
      // go in as explicit rolls and the shared pipeline keeps them. Routed
      // through runRegistrationBatch rather than building instructions
      // locally: this used to be a second copy of the registration logic,
      // and a second copy is where v2 would have been forgotten -- it needs
      // the exam code generated and stored BEFORE the chain is touched, the
      // v2 funding amount, and the submission rent counted. One pipeline
      // means those rules exist once.
      const outcome = await runRegistrationBatch(
        anchorWallet,
        sessionPda,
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
          txSignature: outcome.signatureByRoll.get(p.rollNumber),
        }));

      if (landed.length > 0) {
        const { results: batchResults } = await batchRegister(
          testPda,
          landed,
          outcome.sendResult?.signatures[0] ?? ""
        );
        setResults(batchResults);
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
            (same as direct registration) and each request is marked Registered. Large batches are split across
            several on-chain transactions, but they all go through in a single wallet approval.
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
                  ? `Approve once in your wallet -- this one approval covers all ${progress.totalChunks} transaction${
                      progress.totalChunks === 1 ? "" : "s"
                    }.`
                  : `Registered ${progress.landedItems} of ${progress.totalItems} students -- ${progress.landed} of ${progress.totalChunks} transactions confirmed.`}
              </p>
              {progress.totalChunks > 0 && progress.phase !== "signing" && (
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
