/**
 * What real students actually spent, measured from chain history.
 *
 * `fundingConfig.ts` hands every student 0.06 SOL and says in its own
 * comment that the honest need is nearer 0.009 -- but also that the number
 * must not be lowered until a real exam confirms it, because an
 * underfunded fee payer is not rejected: the RPC accepts the transaction
 * and it is simply never processed, which is indistinguishable from an
 * expiry. There is no production top-up to recover with.
 *
 * So the cut is gated on measurement rather than arithmetic. This module
 * is the pure half of that: it turns a student wallet's transaction
 * history into the one number that matters -- the most that wallet ever
 * needed to be holding -- and decides whether a proposed funding amount
 * would have survived every exam already run.
 *
 * The I/O half (RPC paging, keypair derivation) lives in
 * scripts/auditStudentSpend.ts, so everything decision-shaped here stays
 * testable without a cluster.
 */

/** One transaction that touched a student's derived wallet. */
export type StudentTransaction = {
  signature: string;
  /**
   * This wallet's lamport balance immediately before and after, taken
   * from the transaction's own meta rather than inferred.
   */
  preBalance: number;
  postBalance: number;
  /**
   * The end-of-exam sweep back to the creator (studentIdentity.ts's
   * `sweepUnusedFunds`), or the creator's later `reclaimNoShowFunds`.
   * Excluded from the drawdown: it returns the remainder and would
   * otherwise read as the student's largest "spend".
   */
  isSweep: boolean;
  /**
   * The transaction created a durable-nonce account paid for by this
   * wallet. This is the failure the current 0.06 was sized around, and
   * the batching fix was supposed to have removed it -- so a single
   * occurrence anywhere fails the gate.
   */
  createdNonceAccount: boolean;
};

export type StudentSpend = {
  rollNumber: number;
  address: string;
  transactionCount: number;
  /** Balance the wallet was funded with, i.e. its first observed pre-balance. */
  initialLamports: number;
  /**
   * Peak drawdown: the most this wallet ever had to spend before anything
   * came back. This is the real requirement -- not the total of all fees,
   * which would under-count a wallet that was topped up, and not the final
   * balance, which says nothing about the worst moment.
   */
  peakDrawdownLamports: number;
  /** Lowest balance the wallet held at any point, ignoring the sweep. */
  minPostBalanceLamports: number;
  createdNonceAccount: boolean;
};

export type FundingGateInput = {
  students: StudentSpend[];
  /** What `studentFundingLamports` proposes for this exam's shape. */
  proposedLamports: number;
  /** The fee payer's post-transaction floor, from `feePayerFloorLamports()`. */
  floorLamports: number;
  /**
   * Rent the observed students paid that the proposal will not charge.
   *
   * Without this the v2 comparison is nonsense. Every exam on record ran
   * on v1, where the student's own wallet paid for its CandidateSubmission
   * -- at 50 questions that is 0.0034 SOL, which is about 90% of what the
   * busiest student ever spent. v2 has the sponsor pre-create that account
   * at registration, so a v2 wallet never pays it. Measuring a
   * fees-only proposal against a rent-inclusive drawdown would reject
   * every v2 number no matter how generous.
   *
   * Pass the v1 submission rent for that exam's shape when gating a v2
   * proposal, and zero when gating a v1 one.
   */
  rentCreditLamports?: number;
  /** Headroom required over the worst observed student. */
  margin?: number;
};

export type FundingGateResult = {
  pass: boolean;
  /** Worst observed requirement across every student, including the floor. */
  requiredLamports: number;
  proposedLamports: number;
  /** proposed / required; must reach `margin` to pass. */
  ratio: number;
  margin: number;
  studentsAudited: number;
  /** Reasons the gate failed, in the order they should be acted on. */
  failures: string[];
  /** The student that set `requiredLamports`, for a human to go and look at. */
  worst: StudentSpend | null;
};

/**
 * Reduces one wallet's history to its peak requirement.
 *
 * Transactions are assumed to be in chain order; the caller sorts them,
 * because only it knows the slot. Out-of-order input still produces a
 * safe (never smaller) answer, since the drawdown is taken against the
 * highest balance seen rather than the first.
 */
export function summarizeStudent(
  rollNumber: number,
  address: string,
  transactions: StudentTransaction[]
): StudentSpend {
  const spending = transactions.filter((t) => !t.isSweep);

  const initialLamports = transactions.length > 0 ? Math.max(...transactions.map((t) => t.preBalance)) : 0;

  const minPostBalanceLamports =
    spending.length > 0 ? Math.min(...spending.map((t) => t.postBalance)) : initialLamports;

  return {
    rollNumber,
    address,
    transactionCount: transactions.length,
    initialLamports,
    peakDrawdownLamports: Math.max(0, initialLamports - minPostBalanceLamports),
    minPostBalanceLamports,
    createdNonceAccount: transactions.some((t) => t.createdNonceAccount),
  };
}

/**
 * Decides whether a proposed funding amount is safe to ship.
 *
 * A student needed `peakDrawdown + floor` to get through their exam: the
 * drawdown is what left the wallet, and the floor is what Solana requires
 * it to still hold at the end. Funding below that is the silent-drop
 * failure, so the gate takes the worst student across every exam audited
 * and asks for `margin` on top -- 1.25x by default, because the next exam
 * may be longer, slower, or run while the network is busier.
 *
 * A wallet that created a durable-nonce account fails outright regardless
 * of the numbers: that is the 0.0338 SOL line item the batching fix was
 * meant to remove, it is not refundable, and its reappearance means the
 * premise of the cut is wrong.
 */
export function evaluateFundingGate({
  students,
  proposedLamports,
  floorLamports,
  rentCreditLamports = 0,
  margin = 1.25,
}: FundingGateInput): FundingGateResult {
  const failures: string[] = [];

  if (students.length === 0) {
    return {
      pass: false,
      requiredLamports: 0,
      proposedLamports,
      ratio: 0,
      margin,
      studentsAudited: 0,
      failures: ["no students audited -- run the audit against a real exam first"],
      worst: null,
    };
  }

  let worst: StudentSpend | null = null;
  let requiredLamports = 0;
  for (const student of students) {
    // Never below zero: a student who spent less than the credit simply
    // needed nothing but the floor.
    const spendProposalMustCover = Math.max(0, student.peakDrawdownLamports - rentCreditLamports);
    const required = spendProposalMustCover + floorLamports;
    if (required > requiredLamports) {
      requiredLamports = required;
      worst = student;
    }
  }

  const nonceStudents = students.filter((s) => s.createdNonceAccount);
  if (nonceStudents.length > 0) {
    failures.push(
      `${nonceStudents.length} student(s) still created durable-nonce accounts ` +
        `(roll ${nonceStudents
          .slice(0, 5)
          .map((s) => s.rollNumber)
          .join(", ")}) -- that rent is not recoverable and the cut's premise does not hold`
    );
  }

  const ratio = requiredLamports > 0 ? proposedLamports / requiredLamports : Infinity;
  if (ratio < margin) {
    failures.push(
      `proposed ${proposedLamports} lamports is ${ratio.toFixed(2)}x the worst observed ` +
        `requirement of ${requiredLamports} (roll ${worst?.rollNumber ?? "?"}); need ${margin}x`
    );
  }

  return {
    pass: failures.length === 0,
    requiredLamports,
    proposedLamports,
    ratio,
    margin,
    studentsAudited: students.length,
    failures,
    worst,
  };
}

/** Human-readable gate verdict for the script's stdout. */
export function formatGateResult(result: FundingGateResult): string {
  const sol = (n: number) => `${(n / 1_000_000_000).toFixed(6)} SOL`;
  const lines = [
    `students audited : ${result.studentsAudited}`,
    `worst requirement: ${sol(result.requiredLamports)}${
      result.worst ? ` (roll ${result.worst.rollNumber})` : ""
    }`,
    `proposed funding : ${sol(result.proposedLamports)}`,
    `ratio            : ${result.ratio === Infinity ? "inf" : result.ratio.toFixed(2)}x (need ${result.margin}x)`,
    `verdict          : ${result.pass ? "PASS -- safe to lower funding" : "FAIL -- do not lower funding"}`,
  ];
  for (const failure of result.failures) lines.push(`  - ${failure}`);
  return lines.join("\n");
}
