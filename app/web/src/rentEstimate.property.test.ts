import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  currentRentParams,
  deriveRentParams,
  estimateRegistrationCost,
  estimateSessionCost,
  refreshRentParams,
  resetRentParams,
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
