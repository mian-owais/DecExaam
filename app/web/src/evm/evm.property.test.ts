import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { Wallet, getAddress } from "ethers";
import { generateExamCode, formatExamCode } from "../examCode.ts";
import { leafHash, toHex as hexNoPrefix } from "../merkleResults.ts";
import {
  addressFromWord,
  addressWord,
  computeSessionId,
  isSessionId,
  normalizeSessionId,
  sessionIdBytes,
} from "./encoding.ts";
import { DEC_EXAM_ERROR_NAMES, decExamErrorName, describeEvmError } from "./errors.ts";
import { chunk } from "./batching.ts";
import { queryInWindows } from "./results.ts";
import { deriveStudentPrivateKey, deriveStudentWallet } from "./studentWallet.ts";
import { DecExam__factory } from "./generated/typechain/index.ts";
import { NETWORKS, walletChainParams } from "./network.ts";

const address = fc.uint8Array({ minLength: 20, maxLength: 20 }).map((b) => getAddress(`0x${Buffer.from(b).toString("hex")}`));

const CONTRACT = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const AUTHORITY = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

/* ------------------------------------------------------------------ */
/* Encoding                                                            */
/* ------------------------------------------------------------------ */

/**
 * Pinned against the contract: the value below was returned by
 * `DecExam.sessionIdOf(AUTHORITY, 1)` on a local node (chain 31337, the
 * contract at CONTRACT). `scripts/verifyEvmLifecycle.ts` repeats the
 * comparison against whatever chain it is pointed at.
 */
test("the session id matches the contract's for known inputs", () => {
  assert.equal(
    computeSessionId(31337, CONTRACT, AUTHORITY, 1n),
    "0x7ad1d9e2f0317cbe598fd95d8bdc6823fa0e7eac7ddf864acebe970cf6b5a5f5"
  );
});

test("the session id depends on every input", () => {
  const base = computeSessionId(31337, CONTRACT, AUTHORITY, 1n);
  assert.ok(isSessionId(base));
  assert.notEqual(computeSessionId(43113, CONTRACT, AUTHORITY, 1n), base, "chain");
  assert.notEqual(computeSessionId(31337, AUTHORITY, AUTHORITY, 1n), base, "contract");
  assert.notEqual(computeSessionId(31337, CONTRACT, CONTRACT, 1n), base, "authority");
  assert.notEqual(computeSessionId(31337, CONTRACT, AUTHORITY, 2n), base, "test id");
});

test("session ids are validated and normalized", () => {
  const id = computeSessionId(31337, CONTRACT, AUTHORITY, 1n);
  assert.equal(normalizeSessionId(id.toUpperCase().replace("0X", "0x")), id);
  assert.equal(sessionIdBytes(id).length, 32);
  for (const bad of ["", "0x12", id.slice(2), `${id}00`, "6AcZSp7eKWx7hB8QwTpM1MpzCutxq3qwFvkV8JKex6f8", null, 7]) {
    assert.equal(isSessionId(bad), false, String(bad));
  }
  assert.throws(() => normalizeSessionId("0x12"), /not a session id/);
});

test("an address round-trips through the 32-byte candidate field, left-padded", () => {
  fc.assert(
    fc.property(address, (a) => {
      const word = addressWord(a);
      assert.equal(word.length, 32);
      assert.ok(word.subarray(0, 12).every((b) => b === 0));
      assert.equal(addressFromWord(word), a);
    })
  );
  assert.throws(() => addressFromWord(new Uint8Array(32).fill(1)), /left-padded/);
});

/**
 * The leaf format is unchanged from the Solana program: only the bytes
 * that go into the two identity fields differ. So the Rust vector still
 * holds when those fields are given the same raw bytes...
 */
test("a result leaf still matches the Rust program's vector", () => {
  const leaf = leafHash({
    testSession: new Uint8Array(32).fill(3),
    candidate: new Uint8Array(32).fill(4),
    rollNumber: 21,
    name: "Alice",
    questionCount: 3,
    score: 2,
    attempted: true,
    timeTaken: 30,
    answers: new Uint8Array([0, 1, 2]),
    timestamps: [10, 20, 30],
  });
  assert.equal(hexNoPrefix(leaf), "f42dd8354f5c46fc616a350724225a19c8f30145eddf6f723e10d9fd996a2caa");
});

/** ...and an EVM leaf is that same format with a padded address in the candidate field. */
test("an EVM leaf is bound to its candidate address and its session", () => {
  const session = sessionIdBytes(computeSessionId(31337, CONTRACT, AUTHORITY, 1n));
  const make = (candidate: string, testSession = session) =>
    hexNoPrefix(
      leafHash({
        testSession,
        candidate: addressWord(candidate),
        rollNumber: 1,
        name: "Alice",
        questionCount: 2,
        score: 1,
        attempted: true,
        timeTaken: 5,
        answers: new Uint8Array([0, 0xff]),
        timestamps: [5, 0],
      })
    );
  assert.equal(make(AUTHORITY), make(AUTHORITY.toLowerCase()), "checksum casing is not part of the leaf");
  assert.notEqual(make(AUTHORITY), make(CONTRACT));
  assert.notEqual(make(AUTHORITY), make(AUTHORITY, sessionIdBytes(computeSessionId(43113, CONTRACT, AUTHORITY, 1n))));
});

/* ------------------------------------------------------------------ */
/* Student wallets                                                     */
/* ------------------------------------------------------------------ */

const SESSION = computeSessionId(31337, CONTRACT, AUTHORITY, 1n);
const OTHER_SESSION = computeSessionId(31337, CONTRACT, AUTHORITY, 2n);

test("a code derives the same wallet every time, however it is typed", async () => {
  const code = generateExamCode();
  const a = await deriveStudentWallet(SESSION, 7, code);
  const b = await deriveStudentWallet(SESSION, 7, formatExamCode(code).toLowerCase());
  const c = await deriveStudentWallet(SESSION.toUpperCase().replace("0X", "0x"), 7, ` ${code} `);
  assert.equal(a.address, b.address);
  assert.equal(a.address, c.address);
  assert.equal(new Wallet(await deriveStudentPrivateKey(SESSION, 7, code)).address, a.address);
});

test("the wallet is scoped to its session, roll number and code", async () => {
  const code = generateExamCode();
  const [base, otherRoll, otherSession, otherCode] = await Promise.all([
    deriveStudentWallet(SESSION, 7, code),
    deriveStudentWallet(SESSION, 8, code),
    deriveStudentWallet(OTHER_SESSION, 7, code),
    deriveStudentWallet(SESSION, 7, generateExamCode()),
  ]);
  const all = new Set([base.address, otherRoll.address, otherSession.address, otherCode.address]);
  assert.equal(all.size, 4, "each of session, roll and code must change the wallet");
});

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

test("every contract error is named and described", () => {
  const iface = DecExam__factory.createInterface();
  const declared: string[] = [];
  iface.forEachError((e) => declared.push(e.name));
  // The list the app describes is exactly the list the contract can raise.
  assert.deepEqual([...declared].sort(), [...DEC_EXAM_ERROR_NAMES].sort());

  for (const name of declared) {
    const data = iface.encodeErrorResult(name as never);
    // The shapes providers and wallets actually hand back.
    for (const err of [{ data }, { error: { data } }, { info: { error: { data } } }, { cause: { data } }]) {
      assert.equal(decExamErrorName(err), name);
    }
    assert.notEqual(describeEvmError({ data }), name, `${name} needs a human sentence`);
  }
});

test("failures that are not contract errors are left alone", () => {
  assert.equal(decExamErrorName(new Error("network down")), null);
  assert.equal(decExamErrorName({ data: "0xdeadbeef" }), null);
  assert.equal(decExamErrorName(null), null);
  assert.equal(describeEvmError(new Error("network down")), "network down");
});

/* ------------------------------------------------------------------ */
/* Batching and log windows                                            */
/* ------------------------------------------------------------------ */

test("chunking keeps every item, in order", () => {
  fc.assert(
    fc.property(fc.array(fc.integer()), fc.integer({ min: 1, max: 50 }), (items, size) => {
      const parts = chunk(items, size);
      assert.deepEqual(parts.flat(), items);
      assert.ok(parts.every((p) => p.length >= 1 && p.length <= size));
    })
  );
  assert.throws(() => chunk([1], 0));
});

test("log windows cover the range exactly once and never exceed the cap", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 5000 }),
      fc.integer({ min: 0, max: 5000 }),
      fc.integer({ min: 1, max: 2048 }),
      async (from, span, maxRange) => {
        const to = from + span;
        const windows: [number, number][] = [];
        await queryInWindows(from, to, maxRange, async (a, b) => {
          windows.push([a, b]);
          return [];
        });
        assert.equal(windows[0][0], from);
        assert.equal(windows[windows.length - 1][1], to);
        windows.forEach(([a, b], i) => {
          assert.ok(b - a + 1 <= maxRange);
          if (i > 0) assert.equal(a, windows[i - 1][1] + 1);
        });
      }
    )
  );
});

test("Fuji is chain 43113 with the public RPC and Snowtrace", () => {
  assert.equal(NETWORKS.fuji.chainId, 43113);
  assert.equal(NETWORKS.fuji.rpcUrl, "https://api.avax-test.network/ext/bc/C/rpc");
  assert.equal(walletChainParams(NETWORKS.fuji).chainId, "0xa869");
  assert.equal(NETWORKS.localhost.chainId, 31337);
});
