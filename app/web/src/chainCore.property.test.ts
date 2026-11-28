/**
 * The small pure pieces the EVM core is built from: the dev-wallet guard,
 * the nonce manager, the account conversions, AVAX formatting, call
 * encoding, error descriptions, and the stores keyed by session id.
 */

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { Wallet, makeError, parseEther, type Provider, type TransactionRequest } from "ethers";
import { NETWORKS } from "./evm/network.ts";
import {
  DEV_ACCOUNT_COUNT,
  ResettingNonceManager,
  devAccountAddresses,
  devSigner,
  devWalletAllowed,
} from "./evm/signers.ts";
import { isSessionId } from "./evm/encoding.ts";
import { DecExam__factory } from "./evm/generated/typechain/index.ts";
import { avaxNumber, formatAvax, shortenHex, WEI_PER_AVAX } from "./avax.ts";
import { chainErrorCode, describeError, isUserRejection } from "./chainErrors.ts";
import {
  approveReveal,
  endTest,
  openResults,
  removeStudent,
  revealAnswerKey,
  revealContentKey,
  sendCalls,
  unlockSession,
} from "./examInstructions.ts";
import {
  acceptedAnswersFor,
  revealApprovalCount,
  revealApprovers,
  sameAddress,
  sessionStatusFrom,
  submittedAnswerFor,
  toCandidateAccount,
  toRosterRow,
  toSessionAccount,
  unlockApprovalCount,
  unlockApprovers,
  type TestSessionAccount,
} from "./sessionShape.ts";
import { fakeExam, SESSION_ID } from "./resultTestFixture.ts";
import { loadPaperKey, savePaperKey } from "./paperKeyStore.ts";
import { loadAnswerKey, saveAnswerKey } from "./answerKeyStore.ts";
import { clearExamAnswers, loadExamAnswers, saveExamAnswer } from "./examAnswerStore.ts";
import { clearPendingSubmission, loadPendingSubmission, markPendingSubmission } from "./examSubmissionStore.ts";
import { clearPendingBatch, loadPendingBatch, savePendingBatch } from "./pendingBatchStore.ts";
import { loadRecentSession, saveRecentSession } from "./recentSession.ts";
import { walletChallengeMessage } from "./walletChallenge.ts";

/* ------------------------------------------------------------------ */
/* The dev wallet                                                      */
/* ------------------------------------------------------------------ */

const noProvider = null as unknown as Provider;

test("the dev accounts are Hardhat's, in Hardhat's order", () => {
  const addresses = devAccountAddresses(NETWORKS.localhost);
  assert.equal(addresses.length, DEV_ACCOUNT_COUNT);
  // The first two addresses `npx hardhat node` prints.
  assert.equal(addresses[0], "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
  assert.equal(addresses[1], "0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
  assert.equal(new Set(addresses).size, DEV_ACCOUNT_COUNT);
});

test("the dev wallet does not exist on Fuji", () => {
  assert.equal(devWalletAllowed(NETWORKS.fuji), false);
  assert.deepEqual(devAccountAddresses(NETWORKS.fuji), []);
  for (let i = 0; i < DEV_ACCOUNT_COUNT; i++) {
    assert.throws(() => devSigner(NETWORKS.fuji, noProvider, i), /only on a local Hardhat node/);
  }
});

test("neither the name nor the chain id alone unlocks the dev wallet", () => {
  // A build misconfigured either way must not hand out well-known keys.
  assert.equal(devWalletAllowed({ name: "localhost", chainId: 43113 }), false);
  assert.equal(devWalletAllowed({ name: "fuji", chainId: 31337 }), false);
  assert.equal(devWalletAllowed({ name: "localhost", chainId: 31337 }), true);
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 1_000_000 }), (chainId) => {
      fc.pre(chainId !== 31337);
      assert.equal(devWalletAllowed({ name: "localhost", chainId }), false);
      assert.deepEqual(devAccountAddresses({ name: "localhost", chainId }), []);
    })
  );
});

test("only the offered account indices can be asked for", () => {
  for (const bad of [-1, DEV_ACCOUNT_COUNT, 1.5, Number.NaN]) {
    assert.throws(() => devSigner(NETWORKS.localhost, noProvider, bad), /dev account index/);
  }
});

test("a failed send does not leave a gap in the nonce sequence", async () => {
  // The provider says the account's nonce is 5 throughout. A plain
  // NonceManager would sign the second transaction with nonce 6 after the
  // first failed to send, and it would never be mined.
  const noncesUsed: number[] = [];
  let failNext = true;
  const provider = { getTransactionCount: async () => 5 } as unknown as Provider;
  const inner = {
    provider,
    connect() {
      return inner;
    },
    getAddress: async () => "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    getNonce: async () => 5,
    populateTransaction: async (tx: TransactionRequest) => tx,
    sendTransaction: async (tx: TransactionRequest) => {
      if (failNext) {
        failNext = false;
        throw new Error("insufficient funds for gas");
      }
      noncesUsed.push(Number(tx.nonce));
      return { hash: "0x1" };
    },
  } as unknown as Wallet;
  const signer = new ResettingNonceManager(inner);

  await assert.rejects(() => signer.sendTransaction({ to: inner.getAddress() }), /insufficient funds/);
  await signer.sendTransaction({ to: inner.getAddress() });
  await signer.sendTransaction({ to: inner.getAddress() });
  assert.deepEqual(noncesUsed, [5, 6], "the failed attempt's nonce is reused, then counting resumes");
});

/* ------------------------------------------------------------------ */
/* Account shapes                                                      */
/* ------------------------------------------------------------------ */

async function fixtureSession(overrides = {}): Promise<TestSessionAccount> {
  const view = await fakeExam(new Uint8Array(32).fill(3), { session: overrides }).exam.getSession(SESSION_ID);
  const account = toSessionAccount(view);
  assert.ok(account);
  return account;
}

test("a session view becomes plain values a page can do arithmetic on", async () => {
  const s = await fixtureSession();
  assert.equal(s.sessionId, SESSION_ID);
  assert.equal(typeof s.startTime, "number");
  assert.equal(typeof s.durationSeconds, "number");
  assert.equal(typeof s.resultsPublishedAt, "number");
  assert.equal(typeof s.testId, "bigint");
  assert.equal(s.status, "completed");
  assert.ok(s.revealedAnswerKey instanceof Uint8Array);
  assert.deepEqual(Array.from(s.revealedAnswerKey), [0, 1, 2], "indexable as numbers, like the Vec<u8> it replaced");
  assert.equal(s.resultsRoot.length, 32);
  assert.deepEqual(Array.from(s.resultsRoot), Array(32).fill(3));
});

test("a session that does not exist, or was closed, is null", async () => {
  const view = await fakeExam(new Uint8Array(32), { session: null }).exam.getSession(SESSION_ID);
  assert.equal(toSessionAccount(view), null);
});

test("an unrevealed answer key is empty, not thirty-two zeros", async () => {
  const s = await fixtureSession({ revealedAnswerKey: "0x", keyRevealed: false });
  assert.equal(s.revealedAnswerKey.length, 0);
  assert.equal(acceptedAnswersFor(s, 0), null);
});

test("addresses come back checksummed, and compare regardless of case", async () => {
  const lower = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
  const s = await fixtureSession({ authority: lower, signers: [lower] });
  assert.equal(s.authority, "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
  assert.ok(sameAddress(s.authority, lower));
  assert.ok(sameAddress(s.signers[0], lower.toUpperCase().replace("0X", "0x")));
  assert.equal(sameAddress(s.authority, null), false);
  assert.equal(sameAddress(null, null), false);
});

test("status indices map to the names the UI branches on, and nothing else does", () => {
  assert.deepEqual([0, 1, 2, 3].map(sessionStatusFrom), ["created", "unlocked", "ended", "completed"]);
  assert.deepEqual([0n, 3n].map(sessionStatusFrom), ["created", "completed"]);
  assert.throws(() => sessionStatusFrom(4), /unknown test status/);
});

test("approvers are read off the bitmap in signer order", async () => {
  const signers = devAccountAddresses(NETWORKS.localhost);
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 0, max: 31 }), fc.integer({ min: 0, max: 31 }), async (unlock, reveal) => {
      const s = await fixtureSession({ signers, approvalBitmap: BigInt(unlock), revealApprovalBitmap: BigInt(reveal) });
      const expected = (bits: number) => signers.filter((_, i) => (bits >> i) & 1);
      assert.deepEqual(unlockApprovers(s), expected(unlock));
      assert.deepEqual(revealApprovers(s), expected(reveal));
      assert.equal(unlockApprovalCount(s), expected(unlock).length);
      assert.equal(revealApprovalCount(s), expected(reveal).length);
    })
  );
});

test("a candidate view becomes a paper with byte answers", () => {
  const candidate = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
  const view = {
    exists: true, rollNumber: 7n, candidate, name: "Ada", answers: "0x0102ff", timestamps: [10n, 20n, 0n],
    locked: true, score: 2n, scored: true, attempted: true,
  } as never;
  const paper = toCandidateAccount(view);
  assert.ok(paper);
  assert.equal(paper.candidate, "0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
  assert.equal(paper.rollNumber, 7);
  assert.deepEqual(paper.timestamps, [10, 20, 0]);
  assert.deepEqual(Array.from(submittedAnswerFor(paper, 0) ?? []), [1]);
  assert.equal(submittedAnswerFor(paper, 2), null, "0xFF means unanswered");
  assert.equal(submittedAnswerFor(paper, 9), null, "past the end of the paper");
  assert.equal(toCandidateAccount({ ...(view as object), exists: false } as never), null);

  const row = toRosterRow({ rollNumber: 7n, candidate, name: "Ada", locked: false, score: 0n, scored: false, attempted: true } as never);
  assert.deepEqual(row, {
    rollNumber: 7, candidate: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", name: "Ada",
    locked: false, score: 0, scored: false, attempted: true,
  });
});

/* ------------------------------------------------------------------ */
/* AVAX                                                                */
/* ------------------------------------------------------------------ */

test("amounts format as AVAX, truncated, without trailing zeros", () => {
  assert.equal(formatAvax(0n), "0");
  assert.equal(formatAvax(WEI_PER_AVAX), "1");
  assert.equal(formatAvax(parseEther("1.5")), "1.5");
  assert.equal(formatAvax(parseEther("0.00129999")), "0.0012", "truncated, never rounded up");
  assert.equal(formatAvax(parseEther("12.3456789"), 2), "12.34");
  assert.equal(formatAvax(parseEther("3.999999"), 0), "3");
  assert.equal(formatAvax(-parseEther("0.25")), "-0.25");
});

test("a non-zero amount is never shown as zero", () => {
  assert.equal(formatAvax(1n), "<0.0001");
  assert.equal(formatAvax(parseEther("0.00009")), "<0.0001");
  assert.equal(formatAvax(1n, 2), "<0.01");
  fc.assert(
    fc.property(fc.bigInt({ min: 1n, max: 10n ** 24n }), fc.integer({ min: 0, max: 8 }), (wei, decimals) => {
      const text = formatAvax(wei, decimals);
      assert.notEqual(text, "0");
      assert.ok(!/^0\.0*$/.test(text), text);
    })
  );
});

test("formatting never shows more than the amount held", () => {
  fc.assert(
    fc.property(fc.bigInt({ min: 0n, max: 10n ** 24n }), fc.integer({ min: 0, max: 18 }), (wei, decimals) => {
      const text = formatAvax(wei, decimals);
      if (text.startsWith("<")) return;
      assert.ok(parseEther(text) <= wei, `${text} > ${wei} wei`);
      // And loses less than one unit of the last place shown.
      assert.ok(wei - parseEther(text) < 10n ** BigInt(18 - decimals));
    })
  );
});

test("avaxNumber is the float for charts", () => {
  assert.equal(avaxNumber(parseEther("0.0125")), 0.0125);
  assert.equal(avaxNumber(0n), 0);
});

test("long hex is shortened; short values are left alone", () => {
  assert.equal(shortenHex("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"), "0xf39F...2266");
  assert.equal(shortenHex(SESSION_ID, 10, 8), `${SESSION_ID.slice(0, 10)}...${SESSION_ID.slice(-8)}`);
  assert.equal(shortenHex("0x1234"), "0x1234");
});

/* ------------------------------------------------------------------ */
/* Calls                                                               */
/* ------------------------------------------------------------------ */

const iface = DecExam__factory.createInterface();

test("one call is sent as itself; several go through multicall, in order", async () => {
  const sent: { name: string; args: unknown[] }[] = [];
  const exam = {
    interface: iface,
    getFunction: (name: string) => async (...args: unknown[]) => {
      sent.push({ name, args });
      return { hash: "0x1" };
    },
    multicall: async (data: string[]) => {
      sent.push({ name: "multicall", args: data });
      return { hash: "0x2" };
    },
  } as never;

  await sendCalls(exam, [unlockSession(SESSION_ID)]);
  assert.deepEqual(sent[0], { name: "unlockSession", args: [SESSION_ID] });

  const key = new Uint8Array([1, 0, 3]);
  const salt = new Uint8Array(32).fill(9);
  await sendCalls(exam, [endTest(SESSION_ID), approveReveal(SESSION_ID), revealAnswerKey(SESSION_ID, key, salt), openResults(SESSION_ID)]);
  const bundle = sent[1].args as string[];
  assert.deepEqual(
    bundle.map((data) => iface.parseTransaction({ data })?.name),
    ["endTest", "approveReveal", "revealAnswerKey", "openResults"]
  );
  const reveal = iface.parseTransaction({ data: bundle[2] })!;
  assert.deepEqual(
    [reveal.args[0], Number(reveal.args[1]), reveal.args[2], reveal.args[3]],
    [SESSION_ID, 0, "0x010003", `0x${"09".repeat(32)}`],
    "the whole key in one chunk, starting at index 0"
  );

  await assert.rejects(() => sendCalls(exam, []), /nothing to send/);
});

test("every call builder encodes against the real ABI", () => {
  const calls = [
    unlockSession(SESSION_ID),
    revealContentKey(SESSION_ID, new Uint8Array(32).fill(1)),
    removeStudent(SESSION_ID, 12),
  ];
  for (const c of calls) {
    const data = iface.encodeFunctionData(c.name as never, c.args as never);
    assert.equal(iface.parseTransaction({ data })?.name, c.name);
  }
});

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

test("a contract revert reads as its name and its sentence", () => {
  const err = { data: iface.encodeErrorResult("AlreadyLocked") };
  assert.equal(chainErrorCode(err), "AlreadyLocked");
  assert.equal(describeError(err), "AlreadyLocked: This submission has already been locked");
});

test("a rejection in the wallet is not a contract error, and says what it is", () => {
  const err = makeError("user rejected action", "ACTION_REJECTED", { action: "sendTransaction", reason: "rejected" });
  assert.equal(chainErrorCode(err), null);
  assert.ok(isUserRejection(err));
  assert.match(describeError(err), /rejected in the wallet/);
});

test("a network failure has no error code, so a retry loop keeps trying", () => {
  for (const err of [new TypeError("Failed to fetch"), new Error("timeout"), null, undefined, "boom", {}]) {
    assert.equal(chainErrorCode(err), null);
    assert.equal(isUserRejection(err), false);
  }
});

test("describing an error never throws and never comes back empty", () => {
  fc.assert(
    fc.property(fc.anything(), (value) => {
      const text = describeError(value);
      assert.equal(typeof text, "string");
      assert.ok(text.trim().length > 0);
    })
  );
  assert.equal(describeError(new Error("")), "Error");
  assert.equal(describeError(Object.create(null)), "unknown error");
});

test("ethers' one-line summary is preferred to its message", () => {
  const err = Object.assign(new Error('could not coalesce error (error={ "code": -32000 }, payload={...a page of JSON...})'), {
    shortMessage: "could not coalesce error",
  });
  assert.equal(describeError(err), "could not coalesce error");
});

/* ------------------------------------------------------------------ */
/* Stores keyed by session id                                          */
/* ------------------------------------------------------------------ */

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
});

const arbSessionId = fc
  .array(fc.constantFrom(..."0123456789abcdefABCDEF"), { minLength: 64, maxLength: 64 })
  .map((cs) => `0x${cs.join("")}`);

test("every store finds an entry whatever case the session id is written in", () => {
  fc.assert(
    fc.property(arbSessionId, (id) => {
      store.clear();
      assert.ok(isSessionId(id));
      const upper = `0x${id.slice(2).toUpperCase()}`;
      const lower = id.toLowerCase();

      savePaperKey(upper, new Uint8Array([1, 2, 3]));
      assert.deepEqual(Array.from(loadPaperKey(lower) ?? []), [1, 2, 3]);

      saveAnswerKey(upper, [], [], new Uint8Array([7, 8]));
      assert.deepEqual(Array.from(loadAnswerKey(lower)?.salt ?? []), [7, 8]);

      saveExamAnswer(upper, 4, 1, 2 as never, 3);
      assert.deepEqual(loadExamAnswers(lower, 4)?.answers, [null, 2, null]);
      clearExamAnswers(lower);
      assert.equal(loadExamAnswers(upper, 4), null);

      markPendingSubmission(upper, "manual");
      assert.equal(loadPendingSubmission(lower)?.reason, "manual");
      clearPendingSubmission(lower);
      assert.equal(loadPendingSubmission(upper), null);

      savePendingBatch(upper, [{ name: "Ada", roll: "1" }]);
      assert.equal(loadPendingBatch(lower)?.entries.length, 1);
      clearPendingBatch(lower);
      assert.equal(loadPendingBatch(upper), null);
    }),
    { numRuns: 25 }
  );
});

test("one session's entries are not another's", () => {
  const a = `0x${"aa".repeat(32)}`;
  const b = `0x${"bb".repeat(32)}`;
  savePaperKey(a, new Uint8Array([1]));
  assert.equal(loadPaperKey(b), null);
  saveExamAnswer(a, 1, 0, 1 as never, 2);
  assert.equal(loadExamAnswers(b, 1), null);
  assert.equal(loadExamAnswers(a, 2), null, "nor another student's on the same device");
});

test("the recent session is only ever handed back as a session id", () => {
  assert.equal(loadRecentSession(), null);
  saveRecentSession(`0x${"AB".repeat(32)}`);
  assert.equal(loadRecentSession(), `0x${"ab".repeat(32)}`);

  // What a browser that used the Solana build still has stored.
  store.set("decexam:last-session", "7MQUHeF2cPtR4t2KTvS84K4CHYKghH9fkaRcetU4WVwW");
  assert.equal(loadRecentSession(), null, "a base58 address would link to a route that cannot resolve");
});

/* ------------------------------------------------------------------ */
/* The sign-in challenge                                               */
/* ------------------------------------------------------------------ */

test("the challenge a wallet signs recovers to that wallet, and to no other", async () => {
  const wallet = Wallet.createRandom();
  const { verifyMessage } = await import("ethers");
  const message = walletChallengeMessage(wallet.address, 1_800_000_000_000);
  assert.equal(message, `DecExam teacher sign-in\npubkey:${wallet.address}\ntimestamp:1800000000000`);

  const signature = await wallet.signMessage(message);
  assert.match(signature, /^0x[0-9a-f]{130}$/, "65 bytes, as 0x hex -- the shape the request carries");
  assert.equal(verifyMessage(message, signature), wallet.address);
  assert.notEqual(
    verifyMessage(walletChallengeMessage(wallet.address, 1_800_000_000_001), signature),
    wallet.address,
    "a signature is good for one timestamp only"
  );
});
