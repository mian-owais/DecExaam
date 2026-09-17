import { useState } from "react";
import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { useAnchorWallet } from "@solana/wallet-adapter-react";
import Modal from "./Modal";
import Badge from "./Badge";
import { describeError, programFor, sendBatch, type BatchProgress } from "../solana";
import { lookupRegistrationsByCnic } from "../rollNumber";
import { STUDENT_FUND_LAMPORTS } from "../fundingConfig";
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

      const program = programFor(anchorWallet);
      // `candidatePubkey` is the real, account-bound key the student
      // generated and sealed in their own browser at join-request time
      // (see examKeyVault.ts) -- prepare-register.ts already refuses to
      // return an item with none on file, so every `p` here is guaranteed
      // to have one.
      const instructions = await Promise.all(
        prepared.map((p) =>
          program.methods
            .registerStudent(p.rollNumber, p.fullName, p.cnicHash, new anchor.BN(STUDENT_FUND_LAMPORTS))
            .accounts({ testSession: sessionPda, candidate: new PublicKey(p.candidatePubkey) })
            .instruction()
        )
      );

      // sendBatch picks a plain blockhash or durable nonces based on how
      // many transactions this actually needs, and never asks the wallet to
      // sign more than once. It reports per-item outcomes instead of
      // throwing on partial completion, which is what lets the reconcile
      // step below record whoever did land.
      const result = await sendBatch(anchorWallet, instructions, {
        onProgress: (p) => setProgress(p),
      });

      // The chain decides who landed, not the send layer: a chunk reported
      // `unknown` (we stopped waiting) may still have made it. Previously any
      // failure here skipped batchRegister entirely, leaving students
      // registered on-chain but still `pending` in Postgres forever.
      const onChain = await lookupRegistrationsByCnic(
        sessionPda,
        prepared.map((p) => Uint8Array.from(p.cnicHash))
      );
      const landed = prepared
        .map((p, i) => ({ p, i }))
        .filter(({ i }) => onChain[i].registered)
        .map(({ p, i }) => ({
          requestId: p.requestId,
          // The on-chain roll number is what the student will actually log in
          // with; it can differ from the prepared one if another batch
          // interleaved.
          rollNumber: onChain[i].rollNumber ?? p.rollNumber,
          txSignature: result.signatureForItem[i] ?? undefined,
        }));

      if (landed.length > 0) {
        const { results: batchResults } = await batchRegister(testPda, landed, result.signatures[0] ?? "");
        setResults(batchResults);
      } else {
        setResults([]);
      }

      const missed = prepared.length - landed.length;
      if (missed > 0) {
        setError(
          `${landed.length} of ${prepared.length} registered. ${missed} did not land -- close this and try those again; ` +
            `anyone already registered is skipped automatically. ` +
            `(${describeError(result.chunkOutcomes.find((o) => o.status !== "landed")?.error)})`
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
