import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  evaluateFundingGate,
  summarizeStudent,
  type StudentSpend,
  type StudentTransaction,
} from "./fundingAudit";

/**
 * This gate is the only thing standing between "the arithmetic says 0.003
 * SOL is enough" and a real exam where a student's last transaction is
 * accepted by the RPC and then never processed. It is allowed to be
 * wrong in one direction only: refusing a cut that would have been fine.
 */

const FLOOR = 650_240;

function tx(partial: Partial<StudentTransaction> = {}): StudentTransaction {
  return {
    signature: "sig",
    preBalance: 1_000_000,
    postBalance: 995_000,
    isSweep: false,
    createdNonceAccount: false,
    ...partial,
  };
}

function spend(partial: Partial<StudentSpend> = {}): StudentSpend {
  return {
    rollNumber: 1,
    address: "Stu1",
    transactionCount: 3,
    initialLamports: 60_000_000,
    peakDrawdownLamports: 1_000_000,
    minPostBalanceLamports: 59_000_000,
    createdNonceAccount: false,
    ...partial,
  };
}

test("peak drawdown is measured from the highest balance to the lowest", () => {
  const s = summarizeStudent(7, "Stu", [
    tx({ preBalance: 60_000_000, postBalance: 59_000_000 }),
    tx({ preBalance: 59_000_000, postBalance: 52_000_000 }),
    tx({ preBalance: 52_000_000, postBalance: 55_000_000 }), // a top-up
  ]);
  assert.equal(s.initialLamports, 60_000_000);
  assert.equal(s.minPostBalanceLamports, 52_000_000);
  assert.equal(s.peakDrawdownLamports, 8_000_000);
});

test("the sweep is excluded -- it returns the remainder, it is not a spend", () => {
  const withSweep = summarizeStudent(1, "Stu", [
    tx({ preBalance: 60_000_000, postBalance: 59_000_000 }),
    tx({ preBalance: 59_000_000, postBalance: 0, isSweep: true }),
  ]);
  assert.equal(
    withSweep.peakDrawdownLamports,
    1_000_000,
    "counting the sweep would read the whole funded balance as spend"
  );
  assert.equal(withSweep.transactionCount, 2, "the sweep still counts as a transaction");
});

test("a wallet with no history requires nothing", () => {
  const s = summarizeStudent(1, "Stu", []);
  assert.equal(s.peakDrawdownLamports, 0);
  assert.equal(s.transactionCount, 0);
});

test("a nonce account anywhere in a wallet's history is recorded", () => {
  const s = summarizeStudent(1, "Stu", [tx(), tx({ createdNonceAccount: true }), tx()]);
  assert.ok(s.createdNonceAccount);
});

test("drawdown never goes negative, whatever order the transactions arrive in", () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          preBalance: fc.integer({ min: 0, max: 100_000_000 }),
          postBalance: fc.integer({ min: 0, max: 100_000_000 }),
          isSweep: fc.boolean(),
          createdNonceAccount: fc.boolean(),
        }),
        { maxLength: 40 }
      ),
      (rows) => {
        const s = summarizeStudent(1, "Stu", rows.map((r) => tx(r)));
        assert.ok(s.peakDrawdownLamports >= 0);
        assert.ok(Number.isFinite(s.peakDrawdownLamports));
      }
    )
  );
});

test("the gate requires the floor on top of the worst drawdown", () => {
  const students = [spend({ peakDrawdownLamports: 1_000_000 })];
  // Exactly the drawdown is not enough: the wallet must still hold the floor.
  const tight = evaluateFundingGate({ students, proposedLamports: 1_000_000, floorLamports: FLOOR });
  assert.equal(tight.requiredLamports, 1_650_240);
  assert.equal(tight.pass, false);

  const generous = evaluateFundingGate({
    students,
    proposedLamports: Math.ceil(1_650_240 * 1.25),
    floorLamports: FLOOR,
  });
  assert.equal(generous.pass, true);
});

test("the gate is set by the worst student, not the average", () => {
  const result = evaluateFundingGate({
    students: [
      spend({ rollNumber: 1, peakDrawdownLamports: 100_000 }),
      spend({ rollNumber: 2, peakDrawdownLamports: 9_000_000 }),
      spend({ rollNumber: 3, peakDrawdownLamports: 200_000 }),
    ],
    proposedLamports: 2_000_000,
    floorLamports: FLOOR,
  });
  assert.equal(result.worst?.rollNumber, 2);
  assert.equal(result.requiredLamports, 9_650_240);
  assert.equal(result.pass, false);
});

test("one nonce account fails the gate however generous the funding", () => {
  const result = evaluateFundingGate({
    students: [spend({ peakDrawdownLamports: 1000 }), spend({ rollNumber: 2, createdNonceAccount: true })],
    proposedLamports: 60_000_000,
    floorLamports: FLOOR,
  });
  assert.equal(result.pass, false);
  assert.match(result.failures.join(" "), /durable-nonce/);
});

test("an empty audit never passes", () => {
  const result = evaluateFundingGate({ students: [], proposedLamports: 60_000_000, floorLamports: FLOOR });
  assert.equal(result.pass, false);
  assert.match(result.failures.join(" "), /no students audited/);
});

test("passing implies the proposal covers every student's real requirement", () => {
  fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 0, max: 20_000_000 }), { minLength: 1, maxLength: 30 }),
      fc.integer({ min: 0, max: 80_000_000 }),
      (drawdowns, proposedLamports) => {
        const students = drawdowns.map((d, i) =>
          spend({ rollNumber: i, peakDrawdownLamports: d, createdNonceAccount: false })
        );
        const result = evaluateFundingGate({ students, proposedLamports, floorLamports: FLOOR });
        if (!result.pass) return;
        for (const s of students) {
          assert.ok(
            proposedLamports >= s.peakDrawdownLamports + FLOOR,
            `gate passed but roll ${s.rollNumber} needed more than proposed`
          );
        }
      }
    )
  );
});

/**
 * Every exam on record ran on v1, where the student paid their own
 * submission rent. A v2 proposal covers fees only, so the gate has to
 * discount that rent or it rejects correct numbers.
 */
test("a rent credit is discounted from what the proposal must cover", () => {
  const students = [spend({ peakDrawdownLamports: 3_746_000 })]; // a real roll-6 figure
  const submissionRent = 3_368_040; // 50 questions at cap 1

  const withoutCredit = evaluateFundingGate({
    students,
    proposedLamports: 1_790_240,
    floorLamports: FLOOR,
  });
  assert.equal(withoutCredit.pass, false, "rent-inclusive comparison rejects a fees-only proposal");

  const withCredit = evaluateFundingGate({
    students,
    proposedLamports: 1_790_240,
    floorLamports: FLOOR,
    rentCreditLamports: submissionRent,
  });
  assert.equal(withCredit.requiredLamports, 3_746_000 - submissionRent + FLOOR);
  assert.equal(withCredit.pass, true);
});

test("a credit larger than the spend leaves only the floor", () => {
  const result = evaluateFundingGate({
    students: [spend({ peakDrawdownLamports: 1000 })],
    proposedLamports: FLOOR * 2,
    floorLamports: FLOOR,
    rentCreditLamports: 9_000_000,
  });
  assert.equal(result.requiredLamports, FLOOR, "never negative");
  assert.equal(result.pass, true);
});

test("a credit never lets the gate pass below the floor", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 20_000_000 }),
      fc.integer({ min: 0, max: 20_000_000 }),
      (drawdown, credit) => {
        const result = evaluateFundingGate({
          students: [spend({ peakDrawdownLamports: drawdown })],
          proposedLamports: FLOOR - 1,
          floorLamports: FLOOR,
          rentCreditLamports: credit,
        });
        assert.equal(result.pass, false, "funding under the floor can never pass");
      }
    )
  );
});
