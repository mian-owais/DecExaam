import { useEffect, useState } from "react";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { estimateSessionCost, refreshRentParams, studentFundingLamports } from "../rentEstimate";
import { RPC_URL } from "../rpcConfig";
import { studentFundLamportsFor } from "../fundingConfig";
import { MAX_QUESTIONS } from "../questionTypes";

// Mirrors MAX_SIGNERS in programs/decexam/src/state.rs -- not exported
// client-side anywhere else, so mirrored here same as MAX_SESSION_NAME_LEN
// is in CreateSession.tsx.
const MAX_SIGNERS = 5;

// Reference price only, not a live feed -- keeps the estimate legible
// without pretending to track the market, and keeps a marketing page off
// a third-party price API. Spot price on 2026-10-01; update it when it
// has drifted far enough to mislead. The SOL figures beside each dollar
// amount are the real ones and do not depend on this.
const SOL_PRICE_USD = 118;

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
 * Rent-exemption estimate for visitors.
 *
 * `estimateSessionCost` is shared with the rest of the app rather than
 * being a hand-copied formula here, and its byte counts are a port of
 * state.rs guarded by rentEstimate.property.test.ts. The rent *rate* is
 * read off the chain on mount -- it is a cluster parameter, it has moved
 * before, and no amount of agreement with the Rust would have caught
 * that.
 *
 * Almost everything comes back. The test account's own rent is the one
 * permanent cost (`creatorPermanentSol`). Each student's registration and
 * submission rent is paid by the creator but refunded by `close_candidate`
 * after the dispute window, and the unspent remainder of each student's
 * funded wallet is swept back automatically once they submit
 * (studentIdentity.ts's sweepUnusedFunds). Funding a student covers
 * transaction fees only, since the submission is created at registration.
 */
export default function CostEstimatorDemo() {
  const [questionCount, setQuestionCount] = useState(30);
  const [numSigners, setNumSigners] = useState(3);
  const [students, setStudents] = useState(100);
  // Bumped when the chain answers, to re-run the estimate below with the
  // real rent rate. The rate is module state rather than React state --
  // see rentEstimate.ts -- so this only needs to trigger a render.
  const [, setRentTick] = useState(0);

  useEffect(() => {
    let live = true;
    refreshRentParams({ rpcUrl: RPC_URL }).then(() => {
      if (live) setRentTick((t) => t + 1);
    });
    return () => {
      live = false;
    };
  }, []);

  const est = estimateSessionCost({
    numSigners,
    questionCount,
    nameLen: 40,
    registeredStudents: students,
  });

  // Two different quantities, and conflating them is what went wrong
  // here before: the creator pays ALL of creatorSol up front, but only
  // creatorRefundableSol comes back. The difference is the test account's
  // own rent.
  const creatorRentSol = est.creatorSol;
  const sessionRefundSol = est.creatorRefundableSol;
  const permanentRentSol = est.creatorPermanentSol;
  const fundPerStudent = studentFundLamportsFor({ questionCount });
  const studentFundSol = (fundPerStudent / LAMPORTS_PER_SOL) * students;
  // What a student actually spends on fees (a typical hour-long paper, no
  // safety margin) -- the rest of their funding is swept back.
  const spentPerStudent = studentFundingLamports({
    questionCount,
    durationSeconds: 3600,
    safetyMultiplier: 1,
  }).feeLamports;
  const upfrontSol = creatorRentSol + studentFundSol;
  const studentSweepbackSol = Math.max(0, (fundPerStudent - spentPerStudent) / LAMPORTS_PER_SOL) * students;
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
          <span>Test + student rent + student wallets funded (×{students})</span>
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
          <span>− Refundable (student rent, unused student funds)</span>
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
      {permanentRentSol > 0 && (
        <p className="landing-cost-note">
          Net cost is mostly rent that cannot be reclaimed: {formatSol(permanentRentSol)} for the test account
          itself, plus the network fees students spend sitting the exam. Everything else &mdash; each
          student&rsquo;s registration and submission rent, and unused student funds &mdash; comes back.
        </p>
      )}
    </div>
  );
}
