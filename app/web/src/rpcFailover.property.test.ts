import { test } from "node:test";
import assert from "node:assert/strict";
import { createFailoverFetch } from "./rpcFailover";

const PRIMARY = "https://api.devnet.solana.com";
const FALLBACK = "https://devnet.example-provider.com/?api-key=test";

const BODY = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot" });
const POST = { method: "POST", body: BODY } as const;

/** A fetch stand-in that records every URL it is called with. */
function recorder(respond: (url: string, call: number) => Response | Promise<Response> | Error) {
  const calls: string[] = [];
  const fetchImpl = (async (input: unknown, _init?: unknown) => {
    const url = String(input);
    calls.push(url);
    const outcome = await respond(url, calls.length);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetchImpl };
}

const ok = () => new Response("{}", { status: 200 });
const limited = () => new Response("rate limited", { status: 429 });

/** A controllable clock, so cooldown behaviour is tested without sleeping. */
function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

test("a healthy primary is the only endpoint ever contacted", async () => {
  const { calls, fetchImpl } = recorder(() => ok());
  const { fetch, stats } = createFailoverFetch(PRIMARY, FALLBACK, { fetchImpl });

  for (let i = 0; i < 5; i += 1) assert.equal((await fetch(PRIMARY, POST)).status, 200);

  assert.deepEqual(new Set(calls), new Set([PRIMARY]));
  assert.equal(calls.length, 5, "no extra calls when nothing fails");
  assert.deepEqual(stats(), { failovers: 0, recoveries: 0, usingFallback: false });
});

test("a 429 from the primary is served from the fallback, and never surfaces", async () => {
  const { calls, fetchImpl } = recorder((url) => (url === PRIMARY ? limited() : ok()));
  const { fetch, stats } = createFailoverFetch(PRIMARY, FALLBACK, { fetchImpl });

  const res = await fetch(PRIMARY, POST);

  // 200, not 429: web3.js therefore never enters its own five-attempt,
  // ~7.5s backoff loop, which is the whole point.
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [PRIMARY, FALLBACK]);
  assert.equal(stats().failovers, 1);
  assert.equal(stats().usingFallback, true);
});

test("a network failure on the primary fails over too", async () => {
  const { calls, fetchImpl } = recorder((url) => (url === PRIMARY ? new TypeError("network") : ok()));
  const { fetch } = createFailoverFetch(PRIMARY, FALLBACK, { fetchImpl });

  assert.equal((await fetch(PRIMARY, POST)).status, 200);
  assert.deepEqual(calls, [PRIMARY, FALLBACK]);
});

test("after a failover the cooldown skips the primary, then probes it again", async () => {
  const c = clock();
  let primaryHealthy = false;
  const { calls, fetchImpl } = recorder((url) =>
    url === PRIMARY ? (primaryHealthy ? ok() : limited()) : ok()
  );
  const { fetch, stats } = createFailoverFetch(PRIMARY, FALLBACK, {
    fetchImpl,
    now: c.now,
    cooldownMs: 60_000,
  });

  await fetch(PRIMARY, POST); // primary 429 -> fallback, cooldown starts
  assert.deepEqual(calls, [PRIMARY, FALLBACK]);

  // Inside the window the doomed primary call is not re-paid at all.
  calls.length = 0;
  c.advance(30_000);
  await fetch(PRIMARY, POST);
  await fetch(PRIMARY, POST);
  assert.deepEqual(calls, [FALLBACK, FALLBACK], "cooldown must not touch the primary");

  // Once it expires the primary is tried first again -- still limited, so
  // the fallback serves and the window restarts.
  calls.length = 0;
  c.advance(31_000);
  await fetch(PRIMARY, POST);
  assert.deepEqual(calls, [PRIMARY, FALLBACK]);
  assert.equal(stats().failovers, 2);

  // And when the primary recovers, traffic returns to it immediately
  // rather than waiting the window out.
  primaryHealthy = true;
  calls.length = 0;
  c.advance(61_000);
  await fetch(PRIMARY, POST);
  assert.deepEqual(calls, [PRIMARY], "free endpoint is preferred the moment it works");
  assert.equal(stats().usingFallback, false);
});

test("the primary answering mid-cooldown ends the cooldown early", async () => {
  const c = clock();
  let primaryHealthy = false;
  const { calls, fetchImpl } = recorder((url) =>
    url === PRIMARY ? (primaryHealthy ? ok() : limited()) : new TypeError("fallback down")
  );
  const { fetch, stats } = createFailoverFetch(PRIMARY, FALLBACK, {
    fetchImpl,
    now: c.now,
    cooldownMs: 60_000,
  });

  // Both down: the primary's own 429 is handed back so web3.js can retry.
  assert.equal((await fetch(PRIMARY, POST)).status, 429);

  // The fallback being unreachable must not strand traffic there.
  primaryHealthy = true;
  calls.length = 0;
  await fetch(PRIMARY, POST);
  assert.deepEqual(calls.slice(-1), [PRIMARY]);
  assert.equal(stats().usingFallback, false);
});

test("when both endpoints refuse, the response is returned rather than thrown", async () => {
  const { fetchImpl } = recorder(() => limited());
  const { fetch } = createFailoverFetch(PRIMARY, FALLBACK, { fetchImpl });

  const res = await fetch(PRIMARY, POST);
  assert.equal(res.status, 429, "web3.js needs a real response to run its own backoff");
});

test("when both refuse differently, the primary's response is the one returned", async () => {
  // web3.js retries a 429 but not a 503, so handing back the primary's
  // 429 keeps a recovery path that returning the fallback's 503 destroys.
  const { fetchImpl } = recorder((url) =>
    url === PRIMARY ? limited() : new Response("upstream down", { status: 503 })
  );
  const { fetch } = createFailoverFetch(PRIMARY, FALLBACK, { fetchImpl });

  assert.equal((await fetch(PRIMARY, POST)).status, 429);
});

test("when both endpoints are unreachable, the error propagates", async () => {
  const { fetchImpl } = recorder(() => new TypeError("offline"));
  const { fetch } = createFailoverFetch(PRIMARY, FALLBACK, { fetchImpl });

  await assert.rejects(() => fetch(PRIMARY, POST), /offline/);
});

test("requests not aimed at the primary are passed straight through", async () => {
  const other = "https://api.devnet.solana.com/extra-path";
  const { calls, fetchImpl } = recorder(() => limited());
  const { fetch } = createFailoverFetch(PRIMARY, FALLBACK, { fetchImpl });

  await fetch(other, POST);

  assert.deepEqual(calls, [other], "only the configured primary is ever rerouted");
});

test("a non-replayable body is never sent twice", async () => {
  const { calls, fetchImpl } = recorder(() => limited());
  const { fetch } = createFailoverFetch(PRIMARY, FALLBACK, { fetchImpl });

  // A stream can only be consumed once, so retrying it elsewhere would
  // send an empty or truncated body rather than the same request.
  const stream = new ReadableStream({ start: (c) => c.close() });
  await fetch(PRIMARY, { method: "POST", body: stream, duplex: "half" } as RequestInit);

  assert.deepEqual(calls, [PRIMARY]);
});

// --- hung endpoints ------------------------------------------------------
//
// The failure mode the failover was originally blind to: a 429 is a
// response and a refused connection throws, but an endpoint that accepts
// the request and never answers is neither, so it used to hang forever
// with the fallback never tried.

/** A fetch that never settles for `hangingUrl`, honouring the abort signal. */
function hangingFetch(hangingUrl: string, onOther: () => Response) {
  const calls: string[] = [];
  const fetchImpl = ((url: unknown, init: RequestInit) => {
    calls.push(String(url));
    if (String(url) !== hangingUrl) return Promise.resolve(onOther());
    return new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetchImpl };
}

test("a primary that hangs is abandoned and the fallback answers", async () => {
  const { calls, fetchImpl } = hangingFetch(PRIMARY, ok);
  const { fetch, stats } = createFailoverFetch(PRIMARY, FALLBACK, { fetchImpl, timeoutMs: 60 });

  const started = Date.now();
  const res = await fetch(PRIMARY, POST);

  assert.equal(res.status, 200);
  assert.deepEqual(calls, [PRIMARY, FALLBACK]);
  assert.ok(Date.now() - started < 3000, "must not wait on the hung endpoint");
  assert.equal(stats().failovers, 1);
});

test("when both endpoints hang, it rejects instead of hanging forever", async () => {
  const calls: string[] = [];
  const fetchImpl = ((url: unknown, init: RequestInit) => {
    calls.push(String(url));
    return new Promise<Response>((_r, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  }) as unknown as typeof globalThis.fetch;
  const { fetch } = createFailoverFetch(PRIMARY, FALLBACK, { fetchImpl, timeoutMs: 60 });

  // Rejecting lets web3.js surface an error the UI can show. Hanging is
  // what left a registration stuck on one progress message indefinitely.
  await assert.rejects(() => fetch(PRIMARY, POST));
  assert.deepEqual(calls, [PRIMARY, FALLBACK]);
});

test("with no fallback configured, a hung endpoint still times out", async () => {
  const { calls, fetchImpl } = hangingFetch(PRIMARY, ok);
  const { fetch } = createFailoverFetch(PRIMARY, null, { fetchImpl, timeoutMs: 60 });

  await assert.rejects(() => fetch(PRIMARY, POST));
  assert.deepEqual(calls, [PRIMARY], "nowhere to fail over to, but still bounded");
});

test("with no fallback configured, a healthy endpoint is untouched", async () => {
  const { calls, fetchImpl } = recorder(() => ok());
  const { fetch, stats } = createFailoverFetch(PRIMARY, null, { fetchImpl });

  assert.equal((await fetch(PRIMARY, POST)).status, 200);
  assert.deepEqual(calls, [PRIMARY]);
  assert.equal(stats().usingFallback, false);
});
