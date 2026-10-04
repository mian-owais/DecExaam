import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  candidateSubmissionV2Size,
  currentRentParams,
  deriveRentParams,
  estimateRegistrationCost,
  estimateSessionCost,
  feePayerFloorLamports,
  refreshRentParams,
  resetRentParams,
  studentFundingLamports,
  testSessionV2Size,
} from "./rentEstimate";

/**
 * This module had no tests, and the thing that broke was not the port of
 * the Rust -- that was faithful -- but a *cluster* constant hardcoded
 * with a comment saying it never changes. It changed, and every estimate
 * in the app was 37% high with nothing to catch it.
 *
 * So these cover both: the byte counts against known-good values, and
 * the machinery that now reads the rate off the chain instead of
 * trusting a literal.
 */

const LAMPORTS_PER_SOL = 1_000_000_000;

/** What devnet and mainnet-beta both answered on 2026-10-01. */
const CHAIN_PER_BYTE = 5080;
const CHAIN_OVERHEAD = 128;

/** Build the JSON-RPC batch reply refreshRentParams expects. */
function rpcReply(perByte: number, overhead: number, probeBytes = 1000) {
  return [
    { jsonrpc: "2.0", id: 0, result: (0 + overhead) * perByte },
    { jsonrpc: "2.0", id: 1, result: (probeBytes + overhead) * perByte },
  ];
}

function fakeFetch(body: unknown, ok = true) {
  return (async () =>
    new Response(JSON.stringify(body), { status: ok ? 200 : 500 })) as unknown as typeof globalThis.fetch;
}

beforeEach(() => resetRentParams());

test("the shipped defaults match what the chain actually charges", () => {
  const { lamportsPerByte, accountOverhead } = currentRentParams();
  assert.equal(lamportsPerByte, CHAIN_PER_BYTE);
  assert.equal(accountOverhead, CHAIN_OVERHEAD);
});

test("two probes solve for both constants exactly", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 500_000 }),
      fc.integer({ min: 0, max: 50_000 }),
      fc.integer({ min: 1, max: 100_000 }),
      (perByte, overhead, n) => {
        const derived = deriveRentParams((0 + overhead) * perByte, (n + overhead) * perByte, n);
        assert.deepEqual(derived, { lamportsPerByte: perByte, accountOverhead: overhead });
      }
    )
  );
});

test("a nonsensical pair is rejected rather than repricing the app", () => {
  // Flat (no per-byte cost), inverted, zero-width probe, and absurd rates.
  assert.equal(deriveRentParams(1000, 1000, 1000), null);
  assert.equal(deriveRentParams(5_000_000, 1000, 1000), null);
  assert.equal(deriveRentParams(650240, 5730240, 0), null);
  assert.equal(deriveRentParams(0, 10_000_000_000, 1), null);
});

test("a garbage response leaves the defaults untouched", async () => {
  const before = currentRentParams();
  for (const body of [{}, [], [{ id: 0, result: "nope" }], [{ id: 5, result: 1 }]]) {
    await refreshRentParams({ rpcUrl: "https://rpc.test", fetchImpl: fakeFetch(body) });
    assert.deepEqual(currentRentParams(), before);
  }
});

test("an HTTP failure leaves the defaults untouched and does not throw", async () => {
  const before = currentRentParams();
  await refreshRentParams({ rpcUrl: "https://rpc.test", fetchImpl: fakeFetch(rpcReply(9999, 64), false) });
  assert.deepEqual(currentRentParams(), before);
});

test("a thrown fetch leaves the defaults untouched and does not throw", async () => {
  const before = currentRentParams();
  const boom = (async () => {
    throw new Error("offline");
  }) as unknown as typeof globalThis.fetch;
  await refreshRentParams({ rpcUrl: "https://rpc.test", fetchImpl: boom });
  assert.deepEqual(currentRentParams(), before);
});

test("a real answer is adopted, and estimates move with it", async () => {
  const args = { numSigners: 3, questionCount: 30, answerByteCap: 1, nameLen: 40, registeredStudents: 100 };
  const atDefaults = estimateSessionCost(args).creatorSol;

  // Pretend the cluster doubled its rate; every estimate should follow.
  await refreshRentParams({
    rpcUrl: "https://rpc.test",
    fetchImpl: fakeFetch(rpcReply(CHAIN_PER_BYTE * 2, CHAIN_OVERHEAD)),
  });

  assert.equal(currentRentParams().lamportsPerByte, CHAIN_PER_BYTE * 2);
  assert.ok(
    Math.abs(estimateSessionCost(args).creatorSol - atDefaults * 2) < 1e-9,
    "a doubled rate should double the estimate"
  );
});

/**
 * The split that was wrong: certificate rent was inside the figure the
 * landing page labelled "refundable", but no instruction closes a
 * Certificate -- close_session orphans them by design.
 */
test("creator cost splits into refundable and permanent, and the parts sum", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 5 }),
      fc.integer({ min: 1, max: 120 }),
      fc.integer({ min: 0, max: 2000 }),
      (numSigners, questionCount, registeredStudents) => {
        const e = estimateSessionCost({
          numSigners,
          questionCount,
          answerByteCap: 1,
          nameLen: 40,
          registeredStudents,
        });
        assert.ok(Math.abs(e.creatorRefundableSol + e.creatorPermanentSol - e.creatorSol) < 1e-9);
        assert.ok(e.creatorRefundableSol > 0, "the session account is always refundable");
        // Certificates are one per student, so with no students nothing is locked.
        if (registeredStudents === 0) assert.equal(e.creatorPermanentSol, 0);
        else assert.ok(e.creatorPermanentSol > 0);
      }
    )
  );
});

/**
 * Golden byte counts, computed by hand from state.rs. These are the
 * guard against the TS port drifting away from the Rust -- if a field is
 * added on chain and not here, one of these changes.
 */
test("account sizes match the Rust space_for functions", () => {
  const { lamportsPerByte, accountOverhead } = currentRentParams();
  const rentFor = (bytes: number) => ((bytes + accountOverhead) * lamportsPerByte) / LAMPORTS_PER_SOL;

  // TestSession::space_for(3, 30, 1, 40, 72) = 1068 bytes
  const sessionOnly = estimateSessionCost({
    numSigners: 3,
    questionCount: 30,
    answerByteCap: 1,
    nameLen: 40,
    registeredStudents: 0,
  });
  assert.ok(Math.abs(sessionOnly.creatorSol - rentFor(1068)) < 1e-9, "TestSession is 1068 bytes here");

  // CandidateSubmission::space_for(30, 1) = 355 bytes
  assert.ok(Math.abs(sessionOnly.perStudentSol - rentFor(355)) < 1e-9, "CandidateSubmission is 355 bytes here");

  // Certificate = 8 + INIT_SPACE = 84 bytes, one per student
  const withOne = estimateSessionCost({
    numSigners: 3,
    questionCount: 30,
    answerByteCap: 1,
    nameLen: 40,
    registeredStudents: 1,
  });
  assert.ok(Math.abs(withOne.creatorPermanentSol - rentFor(84)) < 1e-9, "Certificate is 84 bytes");

  // StudentRegistration::space_for(20) = 8+32+4+(4+20)+1 = 69 bytes
  const oneStudent = estimateRegistrationCost([20], 0, 0);
  assert.equal(oneStudent.rentLamports, (69 + accountOverhead) * lamportsPerByte);
});

test("registration cost is funding plus rent plus fees, and scales per student", () => {
  const fund = 60_000_000;
  const one = estimateRegistrationCost([20], fund, 1);
  assert.equal(one.fundingLamports, fund);
  assert.equal(one.feeLamports, 5000);
  assert.equal(one.totalLamports, one.fundingLamports + one.rentLamports + one.feeLamports);
  assert.equal(one.totalSol, one.totalLamports / LAMPORTS_PER_SOL);

  const ten = estimateRegistrationCost(Array(10).fill(20), fund, 1);
  assert.equal(ten.rentLamports, one.rentLamports * 10);
  assert.equal(ten.fundingLamports, fund * 10);
});

/* --------------------------------------------------------------------- */
/* v2 layouts and student funding                                         */
/* --------------------------------------------------------------------- */

/**
 * These must agree with programs/decexam/tests/v2_account_sizes.rs,
 * which checks the same numbers against what Borsh actually writes. The
 * two sides are the reason the cost model can be trusted at all, so they
 * are pinned on both.
 */
test("v2 account sizes match the Rust space_for functions", () => {
  // CandidateSubmissionV2 = 90 + 3q (v1 was 85 + q*(8+cap)).
  assert.equal(candidateSubmissionV2Size(0), 90);
  assert.equal(candidateSubmissionV2Size(120), 450);
  assert.equal(candidateSubmissionV2Size(30), 180);

  // TestSessionV2 at the shape the cost model quotes.
  assert.equal(testSessionV2Size({ numSigners: 3, questionCount: 120, nameLen: 40 }), 649);
});

/**
 * From one question up. v2 carries three fixed bytes v1 does not
 * (layout_version, roll_number, rent_payer_kind), so it is larger on a
 * zero-question exam and smaller on every real one.
 */
test("v2 is smaller than v1 at every real question count", () => {
  assert.ok(candidateSubmissionV2Size(0) > 85, "the crossover claim below depends on this");
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 120 }), (q) => {
      const v1Submission = 85 + q * 9; // cap 1
      assert.ok(
        candidateSubmissionV2Size(q) < v1Submission,
        `v2 ${candidateSubmissionV2Size(q)} should beat v1 ${v1Submission} at q=${q}`
      );
    })
  );
});

test("the fee-payer floor is the rent on a zero-byte account", () => {
  const { lamportsPerByte, accountOverhead } = currentRentParams();
  assert.equal(feePayerFloorLamports(), accountOverhead * lamportsPerByte);
  assert.equal(feePayerFloorLamports(), 650_240);
});

/**
 * The floor is the part the old budget forgot. A funding number below it
 * cannot pay its last transaction, and the failure is silent.
 */
test("funding always covers the fee-payer floor", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(1 as const, 2 as const),
      fc.integer({ min: 1, max: 120 }),
      fc.integer({ min: 60, max: 65_535 }),
      (layoutVersion, questionCount, durationSeconds) => {
        const f = studentFundingLamports({ layoutVersion, questionCount, durationSeconds });
        assert.ok(f.totalLamports > feePayerFloorLamports());
        assert.equal(f.floorLamports, feePayerFloorLamports());
        assert.equal(f.totalLamports, f.floorLamports + f.rentLamports + f.feeLamports);
      }
    )
  );
});

test("funding rises with question count and with duration", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 119 }), (q) => {
      const small = studentFundingLamports({ layoutVersion: 2, questionCount: q, durationSeconds: 3600 });
      const bigger = studentFundingLamports({ layoutVersion: 2, questionCount: q + 1, durationSeconds: 3600 });
      assert.ok(bigger.totalLamports >= small.totalLamports);

      const longer = studentFundingLamports({ layoutVersion: 2, questionCount: q, durationSeconds: 7200 });
      assert.ok(longer.totalLamports >= small.totalLamports);
    })
  );
});

test("v2 drops the submission rent the student used to pay", () => {
  const v1 = studentFundingLamports({ layoutVersion: 1, questionCount: 120, durationSeconds: 7200 });
  const v2 = studentFundingLamports({ layoutVersion: 2, questionCount: 120, durationSeconds: 7200 });
  assert.ok(v1.rentLamports > 0, "v1 students pay their own submission rent");
  assert.equal(v2.rentLamports, 0, "v2 pre-creates the submission at registration");
  assert.ok(v2.totalLamports < v1.totalLamports);
});

/**
 * The whole point of the exercise: both are far under the flat 0.06 SOL
 * in fundingConfig.ts, which is what ties up 6 SOL per 100 students.
 */
test("the formula beats the flat 0.06 SOL at the worst supported shape", () => {
  const FLAT = 60_000_000;
  for (const layoutVersion of [1, 2] as const) {
    const f = studentFundingLamports({ layoutVersion, questionCount: 120, durationSeconds: 65_535 });
    assert.ok(f.totalLamports < FLAT, `v${layoutVersion} worst case ${f.totalLamports} should beat ${FLAT}`);
  }
});

test("a v2 funding amount stays under the on-chain cap", () => {
  // register_student_v2 will reject fund_lamports above 0.01 SOL.
  const CAP = 10_000_000;
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 120 }), fc.integer({ min: 60, max: 65_535 }), (q, d) => {
      const f = studentFundingLamports({ layoutVersion: 2, questionCount: q, durationSeconds: d });
      assert.ok(f.totalLamports <= CAP, `${f.totalLamports} exceeds the on-chain cap`);
    })
  );
});
