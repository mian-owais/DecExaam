/**
 * What real students actually spent, measured from chain history.
 *
 * gasEstimate.ts funds each student from a model: worst-case gas, at the
 * current fee, times a safety margin. A model is only as good as the last
 * time it was checked against an exam that really ran, and the failure it
 * guards against is silent -- a wallet that runs dry mid-paper cannot pay
 * for its next answer, and nothing tops it up.
 *
 * So any change to the funding model is gated on measurement rather than
 * arithmetic. This module is the pure half of that: it turns a student
 * wallet's transaction history into the one number that matters -- the
 * most that wallet ever needed to be holding -- and decides whether a
 * proposed funding amount would have survived every exam already run.
 *
 * Two things the Solana version tracked are gone because the chain has no
 * such thing: a rent-exempt floor (an EVM account may hold any balance,
 * including zero) and durable-nonce accounts.
 *
 * The I/O half -- walking each student's transactions and reading their
 * balance either side -- belongs in a script; everything decision-shaped
 * here stays testable without a node. Amounts are `bigint` wei.
 */

/** One transaction that touched a student's derived wallet. */
export type StudentTransaction = {
  txHash: string;
  /**
   * This wallet's balance in wei immediately before and after: its
   * balance at the previous block and at the transaction's block.
   */
  preBalance: bigint;
  postBalance: bigint;
  /**
   * The end-of-exam sweep back to the creator (studentIdentity.ts's
   * `sweepUnusedFunds`).
   * Excluded from the drawdown: it returns the remainder and would
   * otherwise read as the student's largest "spend".
   */
  isSweep: boolean;
};

export type StudentSpend = {
  rollNumber: number;
  address: string;
  transactionCount: number;
  /** The wallet's highest observed balance: what it was funded with. */
  initialWei: bigint;
  /** The most the wallet was ever down from that, excluding the sweep. */
  peakDrawdownWei: bigint;
  minPostBalanceWei: bigint;
};

export type FundingGateInput = {
  students: StudentSpend[];
  /** The funding amount being considered. */
  proposedWei: bigint;
  /** How many times the worst observed requirement the proposal must be. Defaults to 1.25. */
  margin?: number;
};

export type FundingGateResult = {
  pass: boolean;
  /** The worst observed drawdown: what the proposal has to cover. */
  requiredWei: bigint;
  proposedWei: bigint;
  /** proposed / required, or Infinity when nothing was spent. */
  ratio: number;
  margin: number;
  studentsAudited: number;
  failures: string[];
  worst: StudentSpend | null;
};

const maxOf = (values: bigint[]): bigint => values.reduce((a, b) => (b > a ? b : a));
const minOf = (values: bigint[]): bigint => values.reduce((a, b) => (b < a ? b : a));

/**
 * Collapses one wallet's history into its peak drawdown.
 *
 * "Initial" is the highest balance the wallet ever held, not its first
 * observed one: transactions may arrive in any order, and a wallet topped
 * up mid-exam (a local-development convenience) would otherwise look as
 * if it had spent a negative amount.
 */
export function summarizeStudent(rollNumber: number, address: string, transactions: StudentTransaction[]): StudentSpend {
  const spending = transactions.filter((t) => !t.isSweep);
  const initialWei = transactions.length > 0 ? maxOf(transactions.map((t) => t.preBalance)) : 0n;
  const minPostBalanceWei = spending.length > 0 ? minOf(spending.map((t) => t.postBalance)) : initialWei;
  const drawdown = initialWei - minPostBalanceWei;
  return {
    rollNumber,
    address,
    transactionCount: transactions.length,
    initialWei,
    peakDrawdownWei: drawdown > 0n ? drawdown : 0n,
    minPostBalanceWei,
  };
}

/**
 * Decides whether `proposedWei` would have carried every audited student
 * through their exam with `margin` to spare.
 *
 * Set by the worst student, not the average: funding that covers the
 * typical paper strands whoever changed the most answers. An empty audit
 * never passes -- no evidence is not evidence of safety.
 */
export function evaluateFundingGate({ students, proposedWei, margin = 1.25 }: FundingGateInput): FundingGateResult {
  const failures: string[] = [];

  if (students.length === 0) {
    return {
      pass: false,
      requiredWei: 0n,
      proposedWei,
      ratio: 0,
      margin,
      studentsAudited: 0,
      failures: ["no students audited -- run the audit against a real exam first"],
      worst: null,
    };
  }

  let worst: StudentSpend | null = null;
  let requiredWei = 0n;
  for (const student of students) {
    if (worst === null || student.peakDrawdownWei > requiredWei) {
      requiredWei = student.peakDrawdownWei;
      worst = student;
    }
  }

  // Compared in integers: proposed >= required * margin, with the margin
  // in thousandths. A float ratio of two 18-decimal amounts can land a
  // hair either side of the line; the verdict must not depend on that.
  const marginMilli = BigInt(Math.round(margin * 1000));
  const covers = proposedWei * 1000n >= requiredWei * marginMilli;
  const ratio = requiredWei > 0n ? Number((proposedWei * 1_000_000n) / requiredWei) / 1_000_000 : Infinity;
  if (!covers) {
    failures.push(
      `proposed ${proposedWei} wei is ${ratio.toFixed(2)}x the worst observed ` +
        `requirement of ${requiredWei} (roll ${worst?.rollNumber ?? "?"}); need ${margin}x`
    );
  }

  return {
    pass: failures.length === 0,
    requiredWei,
    proposedWei,
    ratio,
    margin,
    studentsAudited: students.length,
    failures,
    worst,
  };
}

/** The gate's verdict as lines for a terminal. */
export function formatGateResult(result: FundingGateResult, format: (wei: bigint) => string = (w) => `${w} wei`): string {
  const lines = [
    `students audited : ${result.studentsAudited}`,
    `worst requirement: ${format(result.requiredWei)}${result.worst ? ` (roll ${result.worst.rollNumber})` : ""}`,
    `proposed funding : ${format(result.proposedWei)}`,
    `ratio            : ${result.ratio === Infinity ? "inf" : result.ratio.toFixed(2)}x (need ${result.margin}x)`,
    `verdict          : ${result.pass ? "PASS -- safe to lower funding" : "FAIL -- do not lower funding"}`,
  ];
  for (const failure of result.failures) lines.push(`  - ${failure}`);
  return lines.join("\n");
}
