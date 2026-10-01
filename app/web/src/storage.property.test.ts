import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { storage } from "./storage";

/**
 * The store is content-addressed -- the key IS the SHA-256 of the bytes
 * -- and until a student lost an exam to it, `get` never checked that.
 *
 * What made it unrecoverable rather than merely annoying: sw.js serves
 * `/api/storage/` cache-first and never revalidates, so one bad response
 * (captive portal, carrier proxy, truncated body) is replayed forever.
 * The caller decrypts the result, AES-GCM rejects it with a DOMException
 * carrying no message, and the student sees "failed to load question
 * paper:" with nothing after the colon, on every retry, with no way out.
 */

const realFetch = globalThis.fetch;

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

const GOOD = new TextEncoder().encode(JSON.stringify([{ type: "mcq", prompt: "Q1?" }]));
const CORRUPT = new TextEncoder().encode("<html>captive portal</html>");

type Plan = (Uint8Array | number)[];

/** Serves each planned response in turn; a number means that HTTP status. */
function planned(plan: Plan) {
  const calls: { url: string; cache?: string }[] = [];
  globalThis.fetch = (async (input: unknown, init?: { cache?: string }) => {
    calls.push({ url: String(input), cache: init?.cache });
    const next = plan[Math.min(calls.length - 1, plan.length - 1)];
    if (typeof next === "number") return new Response("nope", { status: next });
    return new Response(next as BodyInit, { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return calls;
}

beforeEach(() => {
  delete (globalThis as Record<string, unknown>).caches;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("a good object is returned on the first try", async () => {
  const key = await sha256Hex(GOOD);
  const calls = planned([GOOD]);
  const got = await storage.get(`store://${key}`);
  assert.deepEqual(got, GOOD);
  assert.equal(calls.length, 1, "a healthy fetch must not trigger the recovery path");
});

test("the store:// prefix is optional", async () => {
  const key = await sha256Hex(GOOD);
  planned([GOOD]);
  assert.deepEqual(await storage.get(key), GOOD);
});

test("corrupt bytes are refetched once, bypassing the HTTP cache", async () => {
  const key = await sha256Hex(GOOD);
  const calls = planned([CORRUPT, GOOD]);

  const got = await storage.get(`store://${key}`);

  assert.deepEqual(got, GOOD, "the retry's good copy should be returned");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].cache, undefined, "the first attempt is a normal fetch");
  assert.equal(calls[1].cache, "reload", "the retry must not be served by the HTTP cache");
});

test("corrupt on both attempts throws something a student can act on", async () => {
  const key = await sha256Hex(GOOD);
  const calls = planned([CORRUPT, CORRUPT]);

  await assert.rejects(
    () => storage.get(`store://${key}`),
    (err: Error) => {
      assert.match(err.message, /integrity check/i);
      assert.ok(err.message.trim().length > 0, "the whole point is that this is never blank");
      return true;
    }
  );
  assert.equal(calls.length, 2, "exactly one retry -- never an unbounded loop");
});

test("a poisoned service-worker entry is evicted before the retry", async () => {
  const key = await sha256Hex(GOOD);
  const deleted: string[] = [];
  (globalThis as Record<string, unknown>).caches = {
    keys: async () => ["decexam-cache-v2", "some-other-bucket"],
    open: async (name: string) => ({
      delete: async (url: string) => {
        deleted.push(`${name}:${url}`);
        return true;
      },
    }),
  };

  planned([CORRUPT, GOOD]);
  await storage.get(`store://${key}`);

  // Every bucket, because the page deliberately doesn't import sw.js's
  // CACHE_NAME -- the two would drift.
  assert.equal(deleted.length, 2);
  assert.ok(deleted.every((d) => d.endsWith(`/api/storage/${key}`)), deleted.join(", "));
});

test("missing Cache Storage does not break recovery", async () => {
  const key = await sha256Hex(GOOD);
  // `caches` is already deleted by beforeEach -- the private-mode case.
  planned([CORRUPT, GOOD]);
  assert.deepEqual(await storage.get(`store://${key}`), GOOD);
});

test("a Cache Storage that throws does not mask the real outcome", async () => {
  const key = await sha256Hex(GOOD);
  (globalThis as Record<string, unknown>).caches = {
    keys: async () => {
      throw new Error("storage disabled");
    },
  };
  planned([CORRUPT, GOOD]);
  assert.deepEqual(await storage.get(`store://${key}`), GOOD);
});

test("an HTTP failure still names its status", async () => {
  const key = await sha256Hex(GOOD);
  planned([404]);
  await assert.rejects(
    () => storage.get(`store://${key}`),
    (err: Error) => {
      assert.match(err.message, /404/);
      return true;
    }
  );
});
