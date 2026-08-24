import { useState } from "react";
import { estimateSessionCost } from "../rentEstimate";
import { MAX_QUESTIONS } from "../questionTypes";

// Mirrors MAX_SIGNERS in programs/decexam/src/state.rs -- not exported
// client-side anywhere else, so mirrored here same as MAX_SESSION_NAME_LEN
// is in CreateSession.tsx.
const MAX_SIGNERS = 5;

// Reference price only, not a live feed -- keeps the estimate legible
// without pretending to track the market. Matches the price used
// throughout this app's own cost-analysis conversations.
const SOL_PRICE_USD = 93;

function clampInt(raw: string, min: number, max: number): number {
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function formatSol(n: number): string {
  return `${n.toFixed(4)} SOL`;
}

function formatUsd(n: number): string {
  return `$${(n * SOL_PRICE_USD).toFixed(2)}`;
}

/**
 * Live rent-exemption estimate for visitors, using the exact same
 * `estimateSessionCost` the in-app Create Session page shows a creator
 * while they build a real exam -- not a separate, hand-copied formula that
 * could quietly drift from it.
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
  const totalSol = est.creatorSol + est.perStudentSol * students;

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
          <span>You pay (session + roster, once)</span>
          <span className="landing-cost-value">
            {formatSol(est.creatorSol)} <span className="landing-cost-usd">{formatUsd(est.creatorSol)}</span>
          </span>
        </div>
        <div className="landing-cost-row">
          <span>Each student's exam wallet</span>
          <span className="landing-cost-value">
            {formatSol(est.perStudentSol)} <span className="landing-cost-usd">{formatUsd(est.perStudentSol)}</span>
          </span>
        </div>
        <div className="landing-cost-row landing-cost-total">
          <span>Total</span>
          <span className="landing-cost-value">
            {formatSol(totalSol)} <span className="landing-cost-usd">{formatUsd(totalSol)}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
