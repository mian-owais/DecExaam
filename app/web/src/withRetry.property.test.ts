// Tests for scripts/_env.ts's withRetry: which failures it retries, and
// which it must not.
//
// Retrying the wrong thing is a real hazard in both directions. Too eager
// and a deterministic error (a SQL constraint violation, a bad column) is
// hidden behind a delay and then reported as a "connection problem". Too
// shy and a dropped connection kills a long run partway through, which is
// exactly what happened: an RPC call failed with `TypeError: fetch failed`
// whose real cause, `SocketError: other side closed`, sat three levels down
// the `cause` chain, and the first version of the classifier only read the
// outer message.
//
// Run with: npx tsx --test src/withRetry.property.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { withRetry } from "../scripts/_env.ts";

/**
 * Attaches a `cause` without the two-argument Error constructor. That form
 * works at runtime, but this project's TypeScript `lib` predates the
 * ES2022 signature, and changing the compiler target for one test is the
 * wrong trade.
 */
const withCause = <E extends Error>(e: E, cause: unknown): E => Object.assign(e, { cause });

/** An error shaped the way undici reports a dropped connection. */
function droppedConnection(): Error {
  const socket = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
  return withCause(new TypeError("fetch failed"), socket);
}

/** Fails `n` times with `makeError()`, then succeeds. Counts calls. */
function flaky(n: number, makeError: () => unknown) {
  let calls = 0;
  const fn = async () => {
    calls++;
    if (calls <= n) throw makeError();
    return "ok";
  };
  return { fn, calls: () => calls };
}

// Silence the "retrying in Nms" lines; they are noise in test output.
const quiet = async <T>(run: () => Promise<T>): Promise<T> => {
  const original = console.log;
  console.log = () => {};
  try {
    return await run();
  } finally {
    console.log = original;
  }
};

test("a dropped connection is retried and then succeeds", async () => {
  const f = flaky(1, droppedConnection);
  assert.equal(await quiet(() => withRetry("x", f.fn, 3)), "ok");
  assert.equal(f.calls(), 2);
});

test("the reason is found however deep it sits in the cause chain", async () => {
  // Three levels, with a message at the top that says nothing useful.
  const deep = () => withCause(new Error("request failed"), withCause(new Error("wrapper"), droppedConnection()));
  const f = flaky(1, deep);
  assert.equal(await quiet(() => withRetry("x", f.fn, 3)), "ok");
  assert.equal(f.calls(), 2, "it must have recognised the buried socket error");
});

test("the classic transient codes are retried", async () => {
  for (const msg of ["ETIMEDOUT", "ECONNRESET", "ENETUNREACH", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "socket hang up"]) {
    const f = flaky(1, () => new Error(`connect failed: ${msg}`));
    assert.equal(await quiet(() => withRetry("x", f.fn, 3)), "ok", msg);
    assert.equal(f.calls(), 2, msg);
  }
});

/**
 * The other direction, and the more important one. A deterministic failure
 * fails identically every time, so retrying it only delays the real answer
 * and then mislabels it.
 */
test("a deterministic error is NOT retried", async () => {
  for (const make of [
    () => new Error('duplicate key value violates unique constraint "exam_codes_test_roll_idx"'),
    () => new Error('column "nope" does not exist'),
    () => new TypeError("x is not a function"),
    () => "a thrown string",
  ]) {
    const f = flaky(10, make);
    await assert.rejects(() => quiet(() => withRetry("x", f.fn, 4)));
    assert.equal(f.calls(), 1, "it must fail on the first attempt, not after retries");
  }
});

test("it gives up after the attempt limit and rethrows the last error", async () => {
  const f = flaky(99, droppedConnection);
  await assert.rejects(
    () => quiet(() => withRetry("x", f.fn, 2)),
    (e: unknown) => e instanceof TypeError && e.message === "fetch failed"
  );
  assert.equal(f.calls(), 2);
});

test("a self-referential cause chain cannot loop forever", async () => {
  const a = new Error("fetch failed");
  (a as { cause?: unknown }).cause = a;
  const f = flaky(99, () => a);
  await assert.rejects(() => quiet(() => withRetry("x", f.fn, 2)));
  assert.equal(f.calls(), 2);
});
