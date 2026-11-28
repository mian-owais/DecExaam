/**
 * What a test costs, in gas and in AVAX.
 *
 * This replaces rentEstimate.ts. Solana charged rent for every account an
 * exam created and gave most of it back when the accounts were closed, so
 * that file was mostly rent arithmetic. An EVM chain has no rent: the
 * only cost is gas, paid once, by whoever sends the transaction. Two
 * parties send transactions:
 *
 *   - the creator: creating the test, registering the class, running the
 *     exam, scoring it and publishing results;
 *   - each student, from a wallet derived from their exam code, which
 *     starts empty. The creator funds it at registration (`msg.value` of
 *     `registerStudents`), and whatever the student does not spend is
 *     sent back when they submit (studentIdentity.ts's sweep).
 *
 * So the question "what does this test cost?" has an up-front answer
 * (creator gas + student funding) and a smaller net answer once unspent
 * funding has come back. Both are computed here.
 *
 * The gas figures are measurements against the deployed contract (see
 * evm/README.md, "Gas"), taken on a 120-question paper. Amounts of gas
 * are plain numbers; amounts of AVAX are `bigint` wei.
 *
 * Pure and Node-safe: the current fee per gas and the contract's funding
 * cap are arguments. fundingConfig.ts is the layer that supplies them
 * from the live network.
 */

/* ------------------------------------------------------------------ */
/* Measured gas                                                        */
/* ------------------------------------------------------------------ */

/** A plain value transfer: what sending leftover funds back costs. */
export const TRANSFER_GAS = 21_000;

/** `registerStudents`, per student. Dominated by the new storage each registration writes. */
export const REGISTER_GAS_PER_STUDENT = 151_000;

/** `scoreSubmissions`, per student: grading plus the Merkle append and the leaf event. */
export const SCORE_GAS_PER_STUDENT = 240_000;

export const PUBLISH_RESULTS_GAS = 107_000;

export const SUBMIT_TEST_GAS = 29_000;

/**
 * `submitAnswers` is priced by what it writes, and three terms reproduce
 * the measurements (one first answer: 83k; one changed answer: 49k; all
 * 120 at once: 600k), each from above:
 *
 *   - a flat cost per call that only rewrites slots already in use;
 *   - a storage slot going from empty to non-empty, the first time any
 *     answer lands in it. Answers pack 32 to a slot and their u16
 *     timestamps 16 to a slot, so a 120-question paper initializes 12;
 *   - a small cost per answer in the call.
 */
export const SUBMIT_ANSWERS_BASE_GAS = 49_000;
export const SLOT_INIT_GAS = 22_100;
export const SUBMIT_ANSWERS_GAS_PER_ENTRY = 3_000;
const ANSWERS_PER_SLOT = 32;
const TIMESTAMPS_PER_SLOT = 16;

/**
 * `initializeTestSession`. Measured between 315k (one signer, short name
 * and URI) and 639k (five signers, the longest name and URI allowed); the
 * question count does not move it, since the answer key is not stored
 * until it is revealed. The model below is linear in the three things
 * that do, and sits a little above every measurement.
 */
const INITIALIZE_BASE_GAS = 300_000;
const INITIALIZE_GAS_PER_SIGNER = 25_000;
const INITIALIZE_GAS_PER_STRING_BYTE = 950;

/**
 * The two bundles a creator sends around the exam. Estimates rather than
 * measurements, set generously: approve + unlock + reveal the paper key;
 * and end + approve + reveal the answer key (one slot per 32 questions) +
 * open the results tree.
 */
const UNLOCK_BUNDLE_GAS = 150_000;
const END_AND_REVEAL_BASE_GAS = 250_000;

/** Transactions the batch helpers send per chunk; see evm/batching.ts. */
const REGISTER_CHUNK = 30;
const SCORE_CHUNK = 20;

/** Paid once per transaction on top of what the call itself does. */
const TX_OVERHEAD_GAS = 21_000;

/* ------------------------------------------------------------------ */
/* Fees                                                                */
/* ------------------------------------------------------------------ */

/**
 * The lowest fee per gas a funding estimate will assume, whatever the
 * network reports: 0.1 gwei.
 *
 * Fuji's base fee has been as low as a few wei. Funding a student for an
 * exam at that price would leave them stranded mid-paper by any rise at
 * all -- and the base fee can double in under a minute of congestion --
 * while the saving is too small to see. The floor costs a 120-question,
 * three-hour exam about 0.001 AVAX per student, nearly all of which
 * comes back in the sweep.
 */
export const FEE_FLOOR_WEI = 100_000_000n;

/** `feePerGasWei`, raised to the floor. */
export function effectiveFeePerGas(feePerGasWei: bigint): bigint {
  return feePerGasWei > FEE_FLOOR_WEI ? feePerGasWei : FEE_FLOOR_WEI;
}

/* ------------------------------------------------------------------ */
/* Student funding                                                     */
/* ------------------------------------------------------------------ */

/**
 * How TakeTest.tsx saves answers: it flushes whenever this many are
 * unsaved, and otherwise on a timer. Mirrors `AUTOSAVE_DIRTY_THRESHOLD`
 * and `AUTOSAVE_INTERVAL_MS` there; if those change, change these.
 */
const AUTOSAVE_DIRTY_THRESHOLD = 10;
const AUTOSAVE_INTERVAL_SECONDS = 120;

/** How much headroom funding carries over the worst-case estimate. */
export const DEFAULT_FUNDING_SAFETY = 2;

/** Worst-case exam assumed when the real one is not known yet: the contract's limits. */
const MAX_QUESTIONS = 120;
const MAX_DURATION_SECONDS = 65_535;

export type StudentGasEstimate = {
  /** Total gas across every transaction the student sends. */
  gas: number;
  /** How many transactions that is: the autosave flushes, the final submit, and the sweep. */
  transactions: number;
};

/**
 * The most gas one student can be expected to use sitting an exam.
 *
 * Worst case on every axis at once: the timer fires for the whole
 * duration and the dirty-answer threshold trips for every ten questions
 * (though never more flushes than there are questions), every question is
 * answered and then changed once, and the paper is submitted and the
 * leftover swept.
 */
export function studentGasEstimate({
  questionCount,
  durationSeconds,
}: {
  questionCount: number;
  durationSeconds: number;
}): StudentGasEstimate {
  const q = Math.max(0, Math.floor(questionCount));
  const duration = Math.max(0, durationSeconds);

  const thresholdFlushes = Math.ceil(q / AUTOSAVE_DIRTY_THRESHOLD);
  const intervalFlushes = Math.ceil(duration / AUTOSAVE_INTERVAL_SECONDS);
  const flushes = Math.min(q, thresholdFlushes + intervalFlushes);

  const slots = Math.ceil(q / ANSWERS_PER_SLOT) + Math.ceil(q / TIMESTAMPS_PER_SLOT);
  const entries = 2 * q;

  const gas =
    flushes * SUBMIT_ANSWERS_BASE_GAS +
    slots * SLOT_INIT_GAS +
    entries * SUBMIT_ANSWERS_GAS_PER_ENTRY +
    SUBMIT_TEST_GAS +
    TRANSFER_GAS;
  return { gas, transactions: flushes + 2 };
}

export type StudentFundingInput = {
  questionCount: number;
  durationSeconds: number;
  /** What a transaction sent now would pay per gas, in wei. Raised to `FEE_FLOOR_WEI`. */
  feePerGasWei: bigint;
  /** The contract's per-student cap (`maxStudentFundWei`). Funding above it reverts. */
  maxFundWei: bigint;
  /** Defaults to `DEFAULT_FUNDING_SAFETY`. Pass 1 for the expected spend with no headroom. */
  safetyMultiplier?: number;
};

export type StudentFundingEstimate = StudentGasEstimate & {
  /** The fee per gas the estimate used, after the floor. */
  feePerGasWei: bigint;
  /** gas x fee x safety, before the cap. */
  uncappedWei: bigint;
  /** What to send: `uncappedWei`, or the cap if that is lower. */
  totalWei: bigint;
  /** True when the cap, not the estimate, set `totalWei` -- the exam may outrun its funding at this fee. */
  capped: boolean;
};

/**
 * How much AVAX to put in one student's wallet at registration:
 * worst-case gas, at the current fee, times a safety margin, and never
 * more than the contract will accept.
 */
export function studentFundingWei({
  questionCount,
  durationSeconds,
  feePerGasWei,
  maxFundWei,
  safetyMultiplier = DEFAULT_FUNDING_SAFETY,
}: StudentFundingInput): StudentFundingEstimate {
  const estimate = studentGasEstimate({ questionCount, durationSeconds });
  const fee = effectiveFeePerGas(feePerGasWei);
  // The multiplier is applied in thousandths so a fractional margin
  // (1.5x) stays exact in integer arithmetic.
  const safetyMilli = BigInt(Math.max(0, Math.round(safetyMultiplier * 1000)));
  const uncappedWei = (BigInt(estimate.gas) * fee * safetyMilli) / 1000n;
  const cap = maxFundWei > 0n ? maxFundWei : 0n;
  const capped = uncappedWei > cap;
  return { ...estimate, feePerGasWei: fee, uncappedWei, totalWei: capped ? cap : uncappedWei, capped };
}

/**
 * As `studentFundingWei`, for when the exam's size is not known: assumes
 * the largest and longest paper the contract allows, which in practice
 * means the cap.
 */
export function worstCaseStudentFundingWei(feePerGasWei: bigint, maxFundWei: bigint): StudentFundingEstimate {
  return studentFundingWei({
    questionCount: MAX_QUESTIONS,
    durationSeconds: MAX_DURATION_SECONDS,
    feePerGasWei,
    maxFundWei,
  });
}

/* ------------------------------------------------------------------ */
/* Creator costs                                                       */
/* ------------------------------------------------------------------ */

export type RegistrationCostEstimate = {
  /** AVAX forwarded to student wallets. Unspent funding is swept back after the exam. */
  fundingWei: bigint;
  /** Gas the registration transactions use. */
  gas: number;
  /** That gas at the given fee. Spent, not recoverable. */
  gasWei: bigint;
  /** What the wallet must hold to send the batch: funding plus gas. */
  totalWei: bigint;
  /** How many transactions (and wallet approvals) the batch is. */
  transactions: number;
};

/**
 * What registering `studentCount` students costs the creator right now.
 * Used for the cost preview on the registration page and for the
 * pre-flight balance check, so the two can never disagree.
 */
export function estimateRegistrationCost(
  studentCount: number,
  fundWeiPerStudent: bigint,
  feePerGasWei: bigint
): RegistrationCostEstimate {
  const n = Math.max(0, Math.floor(studentCount));
  const transactions = Math.ceil(n / REGISTER_CHUNK);
  const gas = n * REGISTER_GAS_PER_STUDENT + transactions * TX_OVERHEAD_GAS;
  const fundingWei = fundWeiPerStudent * BigInt(n);
  const gasWei = BigInt(gas) * feePerGasWei;
  return { fundingWei, gas, gasWei, totalWei: fundingWei + gasWei, transactions };
}

export type SessionCostInput = {
  numSigners: number;
  questionCount: number;
  /** Lengths in bytes of the test's name and questions URI. */
  nameLen: number;
  uriLen?: number;
  durationSeconds?: number;
  registeredStudents?: number;
  feePerGasWei: bigint;
  maxFundWei: bigint;
};

export type SessionCostEstimate = {
  /** Gas for every creator transaction over the test's life. */
  creatorGas: number;
  /** The parts of `creatorGas`. */
  breakdown: { create: number; register: number; run: number; score: number; publish: number };
  /** `creatorGas` at the given fee. Spent. */
  creatorGasWei: bigint;
  /** Funding sent to each student's wallet at registration. */
  fundWeiPerStudent: bigint;
  /** Funding for the whole class. Paid up front; mostly returned. */
  studentFundingWei: bigint;
  /** What the class is expected to actually spend sitting the exam. */
  studentSpendWei: bigint;
  /** Funding expected to be swept back to the creator: funding minus spend. */
  sweepBackWei: bigint;
  /** What the creator's wallet needs before starting: gas plus funding. */
  upfrontWei: bigint;
  /** What the test costs once unspent funding has come back. */
  netWei: bigint;
};

/**
 * The whole cost of a test to its creator, for the estimator on the
 * landing page and the summary on the create page.
 *
 * `studentSpendWei` is the same worst-case gas model as funding, without
 * the safety margin; real students use less, so `netWei` leans high.
 */
export function estimateSessionCost({
  numSigners,
  questionCount,
  nameLen,
  uriLen = 72,
  durationSeconds = 3600,
  registeredStudents = 0,
  feePerGasWei,
  maxFundWei,
}: SessionCostInput): SessionCostEstimate {
  const signers = Math.max(0, Math.floor(numSigners));
  const q = Math.max(0, Math.floor(questionCount));
  const students = Math.max(0, Math.floor(registeredStudents));

  const create =
    INITIALIZE_BASE_GAS +
    signers * INITIALIZE_GAS_PER_SIGNER +
    Math.max(0, nameLen + uriLen) * INITIALIZE_GAS_PER_STRING_BYTE;
  const register = estimateRegistrationCost(students, 0n, feePerGasWei).gas;
  const run = UNLOCK_BUNDLE_GAS + END_AND_REVEAL_BASE_GAS + Math.ceil(q / ANSWERS_PER_SLOT) * SLOT_INIT_GAS;
  const score = students * SCORE_GAS_PER_STUDENT + Math.ceil(students / SCORE_CHUNK) * TX_OVERHEAD_GAS;
  const publish = students > 0 ? PUBLISH_RESULTS_GAS : 0;
  const creatorGas = create + register + run + score + publish;
  const creatorGasWei = BigInt(creatorGas) * feePerGasWei;

  const funding = studentFundingWei({ questionCount: q, durationSeconds, feePerGasWei, maxFundWei });
  const spend = studentFundingWei({ questionCount: q, durationSeconds, feePerGasWei, maxFundWei, safetyMultiplier: 1 });
  const studentFunding = funding.totalWei * BigInt(students);
  // Spend is priced at the live fee, not the floored one funding uses: the
  // floor is headroom, not money anyone pays.
  const spendPerStudent = BigInt(spend.gas) * feePerGasWei;
  const studentSpendWei =
    (spendPerStudent < funding.totalWei ? spendPerStudent : funding.totalWei) * BigInt(students);
  const sweepBackWei = studentFunding - studentSpendWei;

  return {
    creatorGas,
    breakdown: { create, register, run, score, publish },
    creatorGasWei,
    fundWeiPerStudent: funding.totalWei,
    studentFundingWei: studentFunding,
    studentSpendWei,
    sweepBackWei,
    upfrontWei: creatorGasWei + studentFunding,
    netWei: creatorGasWei + studentSpendWei,
  };
}
