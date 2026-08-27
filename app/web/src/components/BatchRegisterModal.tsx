import { useState } from "react";
import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { useAnchorWallet } from "@solana/wallet-adapter-react";
import Modal from "./Modal";
import Badge from "./Badge";
import { describeError, programFor, sendInBatches } from "../solana";
import { deriveStudentKeypair } from "../rollNumber";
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

  const handleClose = () => {
    if (step === "working") return;
    setStep("review");
    setError(null);
    setResults([]);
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
      const instructions = await Promise.all(
        prepared.map(async (p) => {
          const { publicKey: candidate } = await deriveStudentKeypair(sessionPda, p.rollNumber);
          return program.methods
            .registerStudent(p.rollNumber, p.fullName, p.cnicHash, new anchor.BN(STUDENT_FUND_LAMPORTS))
            .accounts({ testSession: sessionPda, candidate })
            .instruction();
        })
      );

      let signature = "";
      await sendInBatches(anchorWallet, instructions, 10, (sig) => {
        if (!signature) signature = sig;
      });

      const { results: batchResults } = await batchRegister(
        testPda,
        prepared.map((p) => ({ requestId: p.requestId, rollNumber: p.rollNumber })),
        signature
      );
      setResults(batchResults);
      setStep("done");
      onDone();
    } catch (err) {
      setError(describeError(err));
      setStep("review");
    }
  };

  return (
    <Modal open={open} onClose={handleClose} title="Register selected students" dismissible={step !== "working"}>
      {step !== "done" && (
        <>
          <p className="hint">
            Review the students below before confirming -- this sends one on-chain transaction (your connected
            wallet funds each student's exam wallet, same as direct registration) and marks each request Registered.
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
