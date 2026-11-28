/**
 * A student's signing identity, rebuilt from their exam code.
 *
 * Students have no wallet extension and never see an address. The key is
 * derived from (session id, roll number, exam code) by
 * evm/studentWallet.ts, so typing the same code on any device recovers
 * the same wallet with nothing stored. The creator registered that
 * wallet's address and put a little AVAX in it; the student's browser
 * signs with it directly.
 *
 * Vite-only (sends through chain.ts's shared provider).
 */

import type { Signer } from "ethers";
import { IS_LOCALHOST, balanceOf, examFor, localFaucet, provider, type DecExam } from "./chain";
import { managedSigner } from "./evm/signers";
import { deriveStudentWallet } from "./evm/studentWallet";
import { TRANSFER_GAS } from "./gasEstimate";
import { STUDENT_ALREADY_FUNDED_THRESHOLD_WEI, STUDENT_FUND_WEI_MAX } from "./fundingConfig";

export type StudentIdentity = {
  /** Checksummed address the creator registered for this student. */
  address: string;
  /**
   * Signs and sends as the student, through the app's own provider. It
   * manages its own nonce, so answers can be flushed back-to-back, and
   * forgets its count when a send fails so one refused transaction
   * cannot strand the rest (see ResettingNonceManager).
   */
  signer: Signer;
};

/**
 * The student's wallet for (test, roll number, exam code).
 *
 * Slow on purpose -- the derivation is 600,000 rounds of PBKDF2, roughly
 * a second -- so derive once per login and keep the result, as TakeTest
 * does.
 *
 * Does not validate the code (callers use `isValidExamCode`). A wrong
 * code derives a different wallet that is registered nowhere; compare
 * `address` with the registration's `candidate` to tell.
 */
export async function studentIdentityFor(
  sessionId: string,
  rollNumber: number,
  examCode: string
): Promise<StudentIdentity> {
  const wallet = await deriveStudentWallet(sessionId, rollNumber, examCode);
  return { address: wallet.address, signer: managedSigner(wallet, provider) };
}

/** The contract, bound to a student's signer. */
export function examForStudent(identity: Pick<StudentIdentity, "signer">): DecExam {
  return examFor(identity.signer);
}

/**
 * LOCAL DEVELOPMENT ONLY: tops a student wallet up from the Hardhat
 * node's faucet if it is nearly empty, so an exam can be sat locally even
 * if registration funded it with nothing. Does nothing on any real
 * network, where the creator's funding at registration is the only
 * source and a wallet that runs dry stays dry.
 */
export async function ensureStudentFunded(
  address: string,
  minWei: bigint = STUDENT_ALREADY_FUNDED_THRESHOLD_WEI
): Promise<void> {
  if (!IS_LOCALHOST) return;
  if ((await balanceOf(address)) < minWei) await localFaucet(address, STUDENT_FUND_WEI_MAX);
}

/**
 * Sends whatever the student did not spend back to the wallet that
 * funded them -- the test's `authority`. Called once the paper is
 * submitted and locked, when the student wallet has nothing left to pay
 * for.
 *
 * Sent as a legacy (fixed gas price) transfer so the arithmetic is
 * exact: the wallet is charged `21000 x gasPrice` and not a wei less, so
 * `balance - fee` leaves it at exactly zero. An EIP-1559 transfer has to
 * reserve its fee cap up front and is refunded the difference, which
 * would strand that difference in a wallet nobody will open again.
 *
 * Best-effort: never throws. A sweep that fails costs the creator a few
 * thousandths of an AVAX; a thrown error here would look to the student
 * like their submission failed, which it did not.
 */
export async function sweepUnusedFunds(identity: StudentIdentity, fundedBy: string): Promise<void> {
  try {
    const [balance, fees] = await Promise.all([balanceOf(identity.address), provider.getFeeData()]);
    const gasPrice = fees.maxFeePerGas ?? fees.gasPrice;
    if (!gasPrice) return;
    const value = balance - BigInt(TRANSFER_GAS) * gasPrice;
    if (value <= 0n) return;
    const tx = await identity.signer.sendTransaction({ to: fundedBy, value, gasLimit: TRANSFER_GAS, gasPrice, type: 0 });
    await tx.wait();
  } catch {
    // Best-effort; see above.
  }
}
