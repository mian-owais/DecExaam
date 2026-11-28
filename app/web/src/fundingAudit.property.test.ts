import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  evaluateFundingGate,
  formatGateResult,
  summarizeStudent,
  type StudentSpend,
  type StudentTransaction,
} from "./fundingAudit";

const GWEI = 1_000_000_000n;

function tx(partial: Partial<StudentTransaction> = {}): StudentTransaction {
  return {
    txHash: "0xabc",
    preBalance: 1_000_000n * GWEI,
    postBalance: 995_000n * GWEI,
    isSweep: false,
    ...partial,
  };
}

function spend(partial: Partial<StudentSpend> = {}): StudentSpend {
  return {
    rollNumber: 1,
    address: "0xStu1",
    transactionCount: 3,
    initialWei: 60_000_000n * GWEI,
    peakDrawdownWei: 1_000_000n * GWEI,
    minPostBalanceWei: 59_000_000n * GWEI,
    ...partial,
  };
}

const arbWei = fc.bigInt({ min: 0n, max: 10n ** 18n });

test("peak drawdown is measured from the highest balance to the lowest", () => {
  const s = summarizeStudent(7, "0xStu", [
    tx({ preBalance: 60n * GWEI, postBalance: 59n * GWEI }),
    tx({ preBalance: 59n * GWEI, postBalance: 52n * GWEI }),
    tx({ preBalance: 52n * GWEI, postBalance: 55n * GWEI }), // a top-up
  ]);
  assert.equal(s.initialWei, 60n * GWEI);
  assert.equal(s.minPostBalanceWei, 52n * GWEI);
  assert.equal(s.peakDrawdownWei, 8n * GWEI);
});

test("the sweep is excluded -- it returns the remainder, it is not a spend", () => {
  const withSweep = summarizeStudent(1, "0xStu", [
    tx({ preBalance: 60n * GWEI, postBalance: 59n * GWEI }),
    tx({ preBalance: 59n * GWEI, postBalance: 0n, isSweep: true }),
  ]);
  assert.equal(withSweep.peakDrawdownWei, 1n * GWEI, "counting the sweep would read the whole funded balance as spend");
  assert.equal(withSweep.transactionCount, 2, "the sweep still counts as a transaction");
});

test("a wallet with no history requires nothing", () => {
  const s = summarizeStudent(1, "0xStu", []);
  assert.equal(s.peakDrawdownWei, 0n);
  assert.equal(s.transactionCount, 0);
});

test("amounts beyond what a float can hold are still exact", () => {
  // 2^53 wei is about 0.009 AVAX: every real balance is past the point
  // where a JS number starts rounding.
  const big = 50_000_000_000_000_001n;
  const s = summarizeStudent(1, "0xStu", [tx({ preBalance: big, postBalance: 1n })]);
  assert.equal(s.peakDrawdownWei, big - 1n);
});

test("drawdown never goes negative, whatever order the transactions arrive in", () => {
  fc.assert(
    fc.property(
      fc.array(fc.record({ preBalance: arbWei, postBalance: arbWei, isSweep: fc.boolean() }), { maxLength: 40 }),
      (rows) => {
        const s = summarizeStudent(1, "0xStu", rows.map((r) => tx(r)));
        assert.ok(s.peakDrawdownWei >= 0n);
        assert.ok(s.peakDrawdownWei <= s.initialWei, "a wallet cannot be down by more than it ever held");
      }
    )
  );
});

test("the gate requires the margin on top of the worst drawdown", () => {
  const students = [spend({ peakDrawdownWei: 1_000_000n })];
  const tight = evaluateFundingGate({ students, proposedWei: 1_000_000n });
  assert.equal(tight.requiredWei, 1_000_000n);
  assert.equal(tight.pass, false, "exactly enough is not enough");

  assert.equal(evaluateFundingGate({ students, proposedWei: 1_249_999n }).pass, false);
  assert.equal(evaluateFundingGate({ students, proposedWei: 1_250_000n }).pass, true);
});

test("the gate is set by the worst student, not the average", () => {
  const result = evaluateFundingGate({
    students: [
      spend({ rollNumber: 1, peakDrawdownWei: 100_000n }),
      spend({ rollNumber: 2, peakDrawdownWei: 9_000_000n }),
      spend({ rollNumber: 3, peakDrawdownWei: 200_000n }),
    ],
    proposedWei: 2_000_000n,
  });
  assert.equal(result.worst?.rollNumber, 2);
  assert.equal(result.requiredWei, 9_000_000n);
  assert.equal(result.pass, false);
  assert.match(result.failures.join(" "), /roll 2/);
});

test("an empty audit never passes", () => {
  const result = evaluateFundingGate({ students: [], proposedWei: 10n ** 18n });
  assert.equal(result.pass, false);
  assert.match(result.failures.join(" "), /no students audited/);
});

test("students who spent nothing are covered by any proposal", () => {
  const result = evaluateFundingGate({ students: [spend({ peakDrawdownWei: 0n })], proposedWei: 0n });
  assert.equal(result.pass, true);
  assert.equal(result.ratio, Infinity);
  assert.match(formatGateResult(result), /ratio\s+: inf/);
});

test("passing implies the proposal covers every student's real requirement with the margin", () => {
  fc.assert(
    fc.property(fc.array(arbWei, { minLength: 1, maxLength: 30 }), arbWei, (drawdowns, proposedWei) => {
      const students = drawdowns.map((d, i) => spend({ rollNumber: i, peakDrawdownWei: d }));
      const result = evaluateFundingGate({ students, proposedWei });
      for (const s of students) {
        const covered = proposedWei * 1000n >= s.peakDrawdownWei * 1250n;
        if (result.pass) assert.ok(covered, `gate passed but roll ${s.rollNumber} needed more than proposed`);
      }
      // And the converse: it only fails when someone really is short.
      const everyoneCovered = students.every((s) => proposedWei * 1000n >= s.peakDrawdownWei * 1250n);
      assert.equal(result.pass, everyoneCovered);
    })
  );
});

test("the verdict prints the amounts through the formatter it is given", () => {
  const result = evaluateFundingGate({ students: [spend({ peakDrawdownWei: 5n * GWEI })], proposedWei: 10n * GWEI });
  const text = formatGateResult(result, (wei) => `${wei / GWEI} gwei`);
  assert.match(text, /worst requirement: 5 gwei \(roll 1\)/);
  assert.match(text, /proposed funding : 10 gwei/);
  assert.match(text, /PASS/);
});
