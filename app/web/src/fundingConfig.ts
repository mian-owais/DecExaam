/**
 * How much AVAX a student's exam wallet is funded with, on the network
 * this build talks to.
 *
 * gasEstimate.ts holds the arithmetic and takes the live fee and the
 * contract's cap as arguments, so it can be tested. This file supplies
 * them: the cap from the deployment, the fee from the provider.
 *
 * Vite-only.
 */

import { currentFeePerGas, MAX_STUDENT_FUND_WEI } from "./chain";
import { cached } from "./chainCache";
import { studentFundingWei, worstCaseStudentFundingWei } from "./gasEstimate";

/**
 * The contract's own per-student ceiling (`maxStudentFundWei`, set at
 * deployment). `registerStudents` reverts with `FundingTooLarge` above
 * it, so a buggy or hostile client cannot drain a creator's wallet into
 * a student address. It is also what a student is funded with when the
 * exam's size is not known.
 */
export const STUDENT_FUND_WEI_MAX: bigint = MAX_STUDENT_FUND_WEI;

export type StudentFundInput = {
  questionCount?: number;
  durationSeconds?: number;
};

/**
 * What a transaction sent now would pay per unit of gas, in wei, read at
 * most once every 30 seconds. Pass the result to `studentFundWeiFor` and
 * to gasEstimate.ts's cost functions.
 */
export function loadFeePerGas(): Promise<bigint> {
  return cached("fee-per-gas", 30_000, currentFeePerGas);
}

/**
 * Funding for one student sitting this exam at `feePerGasWei`: the
 * worst-case gas the autosave schedule can use, at that fee, with a
 * safety margin, clamped to the contract's cap.
 *
 * With the exam's size unknown it falls back to the largest paper the
 * contract allows, which in practice is the cap.
 *
 * Synchronous on purpose, so the registration page's preview and the
 * batch that actually sends the money call the same function with the
 * same fee and show the same number.
 */
export function studentFundWeiFor({ questionCount, durationSeconds }: StudentFundInput, feePerGasWei: bigint): bigint {
  if (questionCount === undefined || durationSeconds === undefined) {
    return worstCaseStudentFundingWei(feePerGasWei, STUDENT_FUND_WEI_MAX).totalWei;
  }
  return studentFundingWei({ questionCount, durationSeconds, feePerGasWei, maxFundWei: STUDENT_FUND_WEI_MAX }).totalWei;
}

/**
 * Balance above which a student wallet counts as already funded, for the
 * localhost top-up in studentIdentity.ts: a tenth of the cap.
 */
export const STUDENT_ALREADY_FUNDED_THRESHOLD_WEI: bigint = STUDENT_FUND_WEI_MAX / 10n;
