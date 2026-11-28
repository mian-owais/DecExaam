import { useState } from "react";
import { estimateSessionCost, FEE_FLOOR_WEI } from "../gasEstimate";
import { MAX_QUESTIONS } from "../questionTypes";

// This component sits on the landing page, outside the chain providers:
// it imports gasEstimate.ts (pure arithmetic) and nothing that would pull
// the contract bindings or ethers into the first download.

// Mirrors MAX_SIGNERS in evm/contracts/DecExam.sol -- not exported
// client-side anywhere else, so mirrored here same as MAX_SESSION_NAME_LEN
// is in CreateSession.tsx.
const MAX_SIGNERS = 5;

// The gas price the estimate assumes: gasEstimate.ts's floor, 0.1 gwei.
// A marketing page makes no RPC call to read the live one; the real
// registration page does, and shows the real figure before anything is
// sent.
const FEE_PER_GAS_WEI = FEE_FLOOR_WEI;
const FEE_PER_GAS_GWEI = Number(FEE_PER_GAS_WEI) / 1e9;

// The contract's per-student funding cap (`maxStudentFundWei`), 0.05 AVAX.
// Mirrored rather than imported: the real value lives in the deployment
// config, which this page must not load.
const MAX_STUDENT_FUND_WEI = 50_000_000_000_000_000n;

// Reference price only, not a live feed and not a quote -- it keeps the
// estimate legible in dollars without putting a marketing page on a
// third-party price API. An illustrative round figure: update it when it
// has drifted far enough to mislead. It is shown beside the estimate so
// nobody mistakes it for the market. The AVAX figures beside each dollar
// amount do not depend on it.
const AVAX_PRICE_USD = 25;

// Illustrative service fee, not an on-chain figure -- DecExam itself
// charges nothing today; this is a placeholder for what a $1/student
// business model would add on top of the real gas cost below.
const DECEXAM_FEE_USD_PER_STUDENT = 1;

function clampInt(raw: string, min: number, max: number): number {
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/** Wei as a floating-point number of AVAX. Display only: rounding is tolerated here. */
function weiToAvax(wei: bigint): number {
  return Number(wei) / 1e18;
}

function avaxToUsd(avax: number): number {
  return avax * AVAX_PRICE_USD;
}

function usdToAvax(usd: number): number {
  return usd / AVAX_PRICE_USD;
}

function formatAvax(n: number): string {
  // A non-zero amount too small to show must not read as "free".
  if (n > 0 && n < 0.0001) return "<0.0001 AVAX";
  return `${n.toFixed(4)} AVAX`;
}

function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}

/**
 * Gas-cost estimate for visitors.
 *
 * `estimateSessionCost` is shared with the rest of the app rather than
 * being a hand-copied formula here; its gas figures are measurements
 * against the deployed contract (see gasEstimate.ts).
 *
 * There is no rent on this chain and so nothing locked to get back. A
 * test costs gas, which is spent. The one amount that does come back is
 * the unused part of each student's gas funding: the creator funds every
 * student's exam wallet at registration, and whatever the student has not
 * spent is swept back to the creator when they submit
 * (studentIdentity.ts's sweepUnusedFunds). A student who never submits
 * sweeps nothing back.
 */
export default function CostEstimatorDemo() {
  const [questionCount, setQuestionCount] = useState(30);
  const [numSigners, setNumSigners] = useState(3);
  const [students, setStudents] = useState(100);

  const est = estimateSessionCost({
    numSigners,
    questionCount,
    nameLen: 40,
    registeredStudents: students,
    feePerGasWei: FEE_PER_GAS_WEI,
    maxFundWei: MAX_STUDENT_FUND_WEI,
  });

  // Paid up front: the creator's own gas, plus the funding sent to every
  // student's exam wallet. Only the unspent part of that funding returns.
  const upfrontAvax = weiToAvax(est.upfrontWei);
  const sweepBackAvax = weiToAvax(est.sweepBackWei);
  const feeUsd = students * DECEXAM_FEE_USD_PER_STUDENT;

  const upfrontUsd = avaxToUsd(upfrontAvax) + feeUsd;
  const sweepBackUsd = avaxToUsd(sweepBackAvax);
  const netUsd = upfrontUsd - sweepBackUsd;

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
          <span>Your gas + student exam wallets funded (×{students})</span>
          <span className="landing-cost-value">
            {formatAvax(upfrontAvax)} <span className="landing-cost-usd">{formatUsd(avaxToUsd(upfrontAvax))}</span>
          </span>
        </div>
        <div className="landing-cost-row">
          <span>DecExam fee (${DECEXAM_FEE_USD_PER_STUDENT} × {students} students)</span>
          <span className="landing-cost-value">
            {formatAvax(usdToAvax(feeUsd))} <span className="landing-cost-usd">{formatUsd(feeUsd)}</span>
          </span>
        </div>
        <div className="landing-cost-row landing-cost-subtotal">
          <span>Total upfront</span>
          <span className="landing-cost-value">
            {formatAvax(usdToAvax(upfrontUsd))} <span className="landing-cost-usd">{formatUsd(upfrontUsd)}</span>
          </span>
        </div>
        <div className="landing-cost-row landing-cost-subtract">
          <span>− Swept back (students&rsquo; unused gas funding)</span>
          <span className="landing-cost-value">
            −{formatAvax(sweepBackAvax)} <span className="landing-cost-usd">−{formatUsd(sweepBackUsd)}</span>
          </span>
        </div>
        <div className="landing-cost-row landing-cost-total">
          <span>Net cost</span>
          <span className="landing-cost-value">
            {formatAvax(usdToAvax(netUsd))} <span className="landing-cost-usd">{formatUsd(netUsd)}</span>
          </span>
        </div>
      </div>
      <p className="landing-cost-note">
        The on-chain cost is Avalanche gas, which is spent and not refundable: yours for creating, running and
        scoring the test, and what students spend sitting it. Each student&rsquo;s exam wallet is funded up front
        and its unused remainder is swept back to you when they submit; nothing else is refunded. Estimated at a
        gas price of {FEE_PER_GAS_GWEI} gwei and a reference price of ${AVAX_PRICE_USD} per AVAX &mdash; not live
        figures.
      </p>
    </div>
  );
}