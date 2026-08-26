import { useState } from "react";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { estimateSessionCost } from "../rentEstimate";
import { STUDENT_FUND_LAMPORTS } from "../fundingConfig";
import { MAX_QUESTIONS } from "../questionTypes";

// Mirrors MAX_SIGNERS in programs/decexam/src/state.rs -- not exported
// client-side anywhere else, so mirrored here same as MAX_SESSION_NAME_LEN
// is in CreateSession.tsx.
const MAX_SIGNERS = 5;

// Reference price only, not a live feed -- keeps the estimate legible
// without pretending to track the market. Matches the price used
// throughout this app's own cost-analysis conversations.
const SOL_PRICE_USD = 93;

// Illustrative service fee, not an on-chain figure -- DecExam itself
// charges nothing today; this is a placeholder for what a $1/student
// business model would add on top of the real rent cost below.
const DECEXAM_FEE_USD_PER_STUDENT = 1;

function clampInt(raw: string, min: number, max: number): number {
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function solToUsd(sol: number): number {
  return sol * SOL_PRICE_USD;
}

function usdToSol(usd: number): number {
  return usd / SOL_PRICE_USD;
}

function formatSol(n: number): string {
  return `${n.toFixed(4)} SOL`;
}

function formatUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/**
 * Live rent-exemption estimate for visitors, using the exact same
 * `estimateSessionCost` the in-app Create Session page shows a creator
 * while they build a real exam -- not a separate, hand-copied formula that
 * could quietly drift from it.
 *
 * Two things come back to the creator, not one: `creatorSol` (the session +
 * roster accounts) is reclaimed via `close_session`/`remove_student`, and
 * each student's *funded wallet* (STUDENT_FUND_LAMPORTS, transferred at
 * registration to cover that student's own CandidateSubmission rent + tx
 * fees) has its unspent remainder swept back automatically once they submit
 * (studentIdentity.ts's sweepUnusedFunds) -- STUDENT_FUND_LAMPORTS is sized
 * with headroom above the worst-case rent+fees a student can actually incur
 * (see fundingConfig.ts), so there's always something left to sweep back.
 * What's genuinely gone for good is just the rent a submission actually
 * consumes (`perStudentSol`) and the illustrative per-student fee below it.
 */
export default function CostEstimatorDemo() {
  const [questionCount, setQuestionCount] = useState(30);
  const [numSigners, setNumSigners] = useState(3);
  const [students, setStudents] = useState(100);

  const est = estimateSessionCost({
    numSigners,
    questionCount,
    answerByteCap: 1, // mcq/trueFalse -- DecExam's only question types -- are always exactly 1 byte
    nameLen: 40,
    registeredStudents: students,
  });

  const sessionRefundSol = est.creatorSol;
  const studentFundSol = (STUDENT_FUND_LAMPORTS / LAMPORTS_PER_SOL) * students;
  const upfrontSol = sessionRefundSol + studentFundSol;
  const studentRentSol = est.perStudentSol * students;
  const studentSweepbackSol = Math.max(0, studentFundSol - studentRentSol);
  const feeUsd = students * DECEXAM_FEE_USD_PER_STUDENT;

  const upfrontUsd = solToUsd(upfrontSol) + feeUsd;
  const sessionRefundUsd = solToUsd(sessionRefundSol);
  const studentSweepbackUsd = solToUsd(studentSweepbackSol);
  const refundableUsd = sessionRefundUsd + studentSweepbackUsd;
  const netUsd = upfrontUsd - refundableUsd;

  return (
    <div className="landing-cost-card">
      <div className="landing-cost-inputs">
        <label className="landing-cost-field">
          Questions
          <input
            type="number"
            min={1}
            max={MAX_QUESTIONS}
            value={questionCount}
            onChange={(e) => setQuestionCount(clampInt(e.target.value, 1, MAX_QUESTIONS))}
          />
        </label>
        <label className="landing-cost-field">
          Signers
          <input
            type="number"
            min={1}
            max={MAX_SIGNERS}
            value={numSigners}
            onChange={(e) => setNumSigners(clampInt(e.target.value, 1, MAX_SIGNERS))}
          />
        </label>
        <label className="landing-cost-field">
          Students
          <input
            type="number"
            min={0}
            max={100000}
            value={students}
            onChange={(e) => setStudents(clampInt(e.target.value, 0, 100000))}
          />
        </label>
      </div>

      <div className="landing-cost-results">
        <div className="landing-cost-row">
          <span>Session + roster rent + student wallets funded (×{students})</span>
          <span className="landing-cost-value">
            {formatSol(upfrontSol)} <span className="landing-cost-usd">{formatUsd(solToUsd(upfrontSol))}</span>
          </span>
        </div>
        <div className="landing-cost-row">
          <span>DecExam fee (${DECEXAM_FEE_USD_PER_STUDENT} × {students} students)</span>
          <span className="landing-cost-value">
            {formatSol(usdToSol(feeUsd))} <span className="landing-cost-usd">{formatUsd(feeUsd)}</span>
          </span>
        </div>
        <div className="landing-cost-row landing-cost-subtotal">
          <span>Total upfront</span>
          <span className="landing-cost-value">
            {formatSol(usdToSol(upfrontUsd))} <span className="landing-cost-usd">{formatUsd(upfrontUsd)}</span>
          </span>
        </div>
        <div className="landing-cost-row landing-cost-subtract">
          <span>− Refundable (session rent + unused student funds)</span>
          <span className="landing-cost-value">
            −{formatSol(usdToSol(refundableUsd))}{" "}
            <span className="landing-cost-usd">−{formatUsd(refundableUsd)}</span>
          </span>
        </div>
        <div className="landing-cost-row landing-cost-total">
          <span>Net cost</span>
          <span className="landing-cost-value">
            {formatSol(usdToSol(netUsd))} <span className="landing-cost-usd">{formatUsd(netUsd)}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
