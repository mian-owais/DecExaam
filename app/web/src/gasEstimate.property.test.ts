import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  DEFAULT_FUNDING_SAFETY,
  FEE_FLOOR_WEI,
  REGISTER_GAS_PER_STUDENT,
  SCORE_GAS_PER_STUDENT,
  SUBMIT_TEST_GAS,
  TRANSFER_GAS,
  effectiveFeePerGas,
  estimateRegistrationCost,
  estimateSessionCost,
  studentFundingWei,
  studentGasEstimate,
  worstCaseStudentFundingWei,
} from "./gasEstimate";

const GWEI = 1_000_000_000n;
/** The cap the deploy script sets: 0.05 AVAX. */
const CAP = 50_000_000_000_000_000n;

const arbQuestions = fc.integer({ min: 1, max: 120 });
const arbDuration = fc.integer({ min: 60, max: 65_535 });
const arbFee = fc.bigInt({ min: 1n, max: 500n * GWEI });

/* ------------------------------------------------------------------ */
/* The gas model against what was measured                             */
/* ------------------------------------------------------------------ */

// From evm/README.md, on a 120-question paper. The model must never come
// in under a measurement: an under-estimate is a student who cannot pay
// for their last answer.
const MEASURED = { firstAnswer: 83_000, allAtOnce: 600_000, submitTest: 29_000 };

test("one flush of one first answer is covered", () => {
  // A one-question exam too short for the timer to matter: one flush.
  const { gas, transactions } = studentGasEstimate({ questionCount: 1, durationSeconds: 1 });
  assert.equal(transactions, 3, "one flush, the submit, and the sweep");
  assert.ok(gas - SUBMIT_TEST_GAS - TRANSFER_GAS >= MEASURED.firstAnswer);
});

test("a full paper is covered even if it all went in one call", () => {
  const { gas } = studentGasEstimate({ questionCount: 120, durationSeconds: 1 });
  assert.ok(gas >= MEASURED.allAtOnce + MEASURED.submitTest + TRANSFER_GAS, `${gas} gas`);
});

test("there are never more flushes than questions", () => {
  fc.assert(
    fc.property(arbQuestions, arbDuration, (questionCount, durationSeconds) => {
      const { transactions } = studentGasEstimate({ questionCount, durationSeconds });
      assert.ok(transactions - 2 <= questionCount);
      assert.ok(transactions >= 3);
    })
  );
});

test("more questions or more time never needs less gas", () => {
  fc.assert(
    fc.property(arbQuestions, arbDuration, (q, d) => {
      const base = studentGasEstimate({ questionCount: q, durationSeconds: d }).gas;
      assert.ok(studentGasEstimate({ questionCount: Math.min(120, q + 1), durationSeconds: d }).gas >= base);
      assert.ok(studentGasEstimate({ questionCount: q, durationSeconds: d + 600 }).gas >= base);
    })
  );
});

test("nonsense sizes are treated as empty rather than producing negative gas", () => {
  const { gas, transactions } = studentGasEstimate({ questionCount: -5, durationSeconds: -1 });
  assert.equal(transactions, 2);
  assert.equal(gas, SUBMIT_TEST_GAS + TRANSFER_GAS);
});

/* ------------------------------------------------------------------ */
/* Funding                                                             */
/* ------------------------------------------------------------------ */

test("funding is gas x fee x safety when that fits under the cap", () => {
  const fee = 2n * GWEI;
  const est = studentFundingWei({ questionCount: 30, durationSeconds: 3600, feePerGasWei: fee, maxFundWei: CAP });
  assert.equal(est.capped, false);
  assert.equal(est.totalWei, BigInt(est.gas) * fee * BigInt(DEFAULT_FUNDING_SAFETY));
  assert.equal(est.totalWei, est.uncappedWei);
});

test("funding never exceeds the contract's cap, whatever the fee", () => {
  fc.assert(
    fc.property(arbQuestions, arbDuration, arbFee, (questionCount, durationSeconds, feePerGasWei) => {
      const est = studentFundingWei({ questionCount, durationSeconds, feePerGasWei, maxFundWei: CAP });
      assert.ok(est.totalWei <= CAP, "registerStudents would revert with FundingTooLarge");
      assert.equal(est.capped, est.uncappedWei > CAP);
      assert.equal(est.totalWei, est.capped ? CAP : est.uncappedWei);
    })
  );
});

test("funding covers the worst-case gas at the fee it was computed for, unless capped", () => {
  fc.assert(
    fc.property(arbQuestions, arbDuration, arbFee, (questionCount, durationSeconds, feePerGasWei) => {
      const est = studentFundingWei({ questionCount, durationSeconds, feePerGasWei, maxFundWei: CAP });
      if (est.capped) return;
      assert.ok(est.totalWei >= BigInt(est.gas) * feePerGasWei * BigInt(DEFAULT_FUNDING_SAFETY));
    })
  );
});

test("a near-zero network fee is raised to the floor, not trusted", () => {
  // Fuji has reported base fees of a few wei. Funding at that price would
  // strand every student the first time the fee moved.
  const atTenWei = studentFundingWei({ questionCount: 40, durationSeconds: 3600, feePerGasWei: 10n, maxFundWei: CAP });
  const atFloor = studentFundingWei({ questionCount: 40, durationSeconds: 3600, feePerGasWei: FEE_FLOOR_WEI, maxFundWei: CAP });
  assert.equal(atTenWei.feePerGasWei, FEE_FLOOR_WEI);
  assert.equal(atTenWei.totalWei, atFloor.totalWei);
  assert.equal(effectiveFeePerGas(0n), FEE_FLOOR_WEI);
  assert.equal(effectiveFeePerGas(FEE_FLOOR_WEI + 1n), FEE_FLOOR_WEI + 1n);
});

test("a higher fee never lowers funding", () => {
  fc.assert(
    fc.property(arbQuestions, arbDuration, arbFee, arbFee, (questionCount, durationSeconds, a, b) => {
      const [low, high] = a < b ? [a, b] : [b, a];
      const atLow = studentFundingWei({ questionCount, durationSeconds, feePerGasWei: low, maxFundWei: CAP }).totalWei;
      const atHigh = studentFundingWei({ questionCount, durationSeconds, feePerGasWei: high, maxFundWei: CAP }).totalWei;
      assert.ok(atHigh >= atLow);
    })
  );
});

test("a fractional safety margin is applied exactly", () => {
  const fee = 3n * GWEI;
  const one = studentFundingWei({ questionCount: 10, durationSeconds: 600, feePerGasWei: fee, maxFundWei: CAP, safetyMultiplier: 1 });
  const oneAndHalf = studentFundingWei({ questionCount: 10, durationSeconds: 600, feePerGasWei: fee, maxFundWei: CAP, safetyMultiplier: 1.5 });
  assert.equal(oneAndHalf.totalWei * 2n, one.totalWei * 3n);
});

test("a zero or negative cap funds nothing rather than throwing", () => {
  for (const maxFundWei of [0n, -5n]) {
    const est = studentFundingWei({ questionCount: 10, durationSeconds: 600, feePerGasWei: GWEI, maxFundWei });
    assert.equal(est.totalWei, 0n);
    assert.equal(est.capped, true);
  }
});

test("with the exam's size unknown, funding assumes the largest paper allowed", () => {
  fc.assert(
    fc.property(arbQuestions, arbDuration, arbFee, (questionCount, durationSeconds, feePerGasWei) => {
      const known = studentFundingWei({ questionCount, durationSeconds, feePerGasWei, maxFundWei: CAP });
      const unknown = worstCaseStudentFundingWei(feePerGasWei, CAP);
      assert.ok(unknown.totalWei >= known.totalWei);
    })
  );
});

test("a typical exam on a quiet network costs a student well under a hundredth of an AVAX", () => {
  // 40 questions, one hour, at the fee floor. A regression that put the
  // estimate back in "whole AVAX per student" territory should be loud.
  const est = studentFundingWei({ questionCount: 40, durationSeconds: 3600, feePerGasWei: 10n, maxFundWei: CAP });
  assert.ok(est.totalWei < 10n ** 16n, `${est.totalWei} wei`);
  assert.ok(est.totalWei > 0n);
});

/* ------------------------------------------------------------------ */
/* What the creator pays                                               */
/* ------------------------------------------------------------------ */

test("a registration batch costs its funding plus its gas, and nothing else", () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 500 }), fc.bigInt({ min: 0n, max: CAP }), arbFee, (n, fund, fee) => {
      const cost = estimateRegistrationCost(n, fund, fee);
      assert.equal(cost.fundingWei, fund * BigInt(n));
      assert.equal(cost.gasWei, BigInt(cost.gas) * fee);
      assert.equal(cost.totalWei, cost.fundingWei + cost.gasWei);
      assert.equal(cost.transactions, Math.ceil(n / 30), "thirty registrations per transaction");
      assert.ok(cost.gas >= n * REGISTER_GAS_PER_STUDENT);
    })
  );
});

test("registering nobody costs nothing", () => {
  assert.deepEqual(estimateRegistrationCost(0, CAP, GWEI), {
    fundingWei: 0n,
    gas: 0,
    gasWei: 0n,
    totalWei: 0n,
    transactions: 0,
  });
});

const sessionInput = { numSigners: 3, questionCount: 30, nameLen: 40, feePerGasWei: 2n * GWEI, maxFundWei: CAP };

test("a session's parts add up, and the net never exceeds the up-front cost", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 5 }),
      arbQuestions,
      fc.integer({ min: 0, max: 400 }),
      arbFee,
      (numSigners, questionCount, registeredStudents, feePerGasWei) => {
        const est = estimateSessionCost({ ...sessionInput, numSigners, questionCount, registeredStudents, feePerGasWei });
        const b = est.breakdown;
        assert.equal(est.creatorGas, b.create + b.register + b.run + b.score + b.publish);
        assert.equal(est.creatorGasWei, BigInt(est.creatorGas) * feePerGasWei);
        assert.equal(est.studentFundingWei, est.fundWeiPerStudent * BigInt(registeredStudents));
        assert.equal(est.upfrontWei, est.creatorGasWei + est.studentFundingWei);
        assert.equal(est.netWei, est.upfrontWei - est.sweepBackWei);
        assert.ok(est.sweepBackWei >= 0n, "students cannot spend more than they were given");
        assert.ok(est.netWei <= est.upfrontWei);
        assert.ok(b.score >= registeredStudents * SCORE_GAS_PER_STUDENT);
      }
    )
  );
});

test("an empty test costs only its own creation and running", () => {
  const est = estimateSessionCost({ ...sessionInput, registeredStudents: 0 });
  assert.equal(est.breakdown.register, 0);
  assert.equal(est.breakdown.score, 0);
  assert.equal(est.breakdown.publish, 0);
  assert.equal(est.studentFundingWei, 0n);
  assert.equal(est.upfrontWei, est.creatorGasWei);
});

test("creating a test is estimated above every measured case", () => {
  // Measured with eth_estimateGas against the deployed contract:
  // (signers, name bytes, URI bytes) -> gas.
  const measured: [number, number, number, number][] = [
    [1, 5, 20, 314_564],
    [5, 5, 20, 412_558],
    [1, 80, 200, 541_044],
    [5, 80, 200, 639_038],
    [3, 40, 72, 474_756],
  ];
  for (const [numSigners, nameLen, uriLen, gas] of measured) {
    const est = estimateSessionCost({ ...sessionInput, numSigners, nameLen, uriLen, questionCount: 120 });
    assert.ok(est.breakdown.create >= gas, `${numSigners} signers, ${nameLen}+${uriLen} bytes: ${est.breakdown.create} < ${gas}`);
    assert.ok(est.breakdown.create < gas * 1.2, "and not wildly above it");
  }
});

test("more students never makes a test cheaper", () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 300 }), fc.integer({ min: 0, max: 300 }), (a, b) => {
      const [few, many] = a < b ? [a, b] : [b, a];
      const small = estimateSessionCost({ ...sessionInput, registeredStudents: few });
      const large = estimateSessionCost({ ...sessionInput, registeredStudents: many });
      assert.ok(large.upfrontWei >= small.upfrontWei);
      assert.ok(large.netWei >= small.netWei);
    })
  );
});
