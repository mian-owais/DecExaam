import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { generateQuestionDrafts, resetProviderCooldowns } from "../aiQuestionGen";
import type { AiCredentials } from "./types";

/**
 * The fallback chain, exercised through the public entry point with an
 * injected fetch. The invariant these tests exist to protect: an LLM
 * call is not idempotent and spends a free-tier quota, so the chain must
 * never make a second call for a failure the second provider will also
 * hit -- and must never make one at all when the first provider worked.
 */

const BOTH: AiCredentials = { v: 2, preferred: "openrouter", openrouter: "sk-or-secret", gemini: "AIza-secret" };

const GEMINI_HOST = "generativelanguage.googleapis.com";
const OPENROUTER_HOST = "openrouter.ai";

function payload(n = 3): string {
  return JSON.stringify({
    questions: Array.from({ length: n }, (_, i) => ({
      type: "mcq",
      prompt: `Question ${i}?`,
      options: ["a", "b", "c", "d"],
      correctOptionIndex: i % 4,
    })),
  });
}

/** Gemini's Interactions envelope. */
const geminiOk = (text = payload()) => new Response(JSON.stringify({ output_text: text }), { status: 200 });
/** OpenRouter's OpenAI-shaped envelope. */
const openRouterOk = (text = payload()) =>
  new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });

/** A fetch stand-in that records every URL and request it is called with. */
function recorder(respond: (host: string, call: number) => Response | Error) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fetchImpl = (async (input: unknown, init?: { headers?: Record<string, string>; body?: unknown }) => {
    const url = String(input);
    calls.push({ url, headers: init?.headers ?? {}, body: String(init?.body ?? "") });
    const host = new URL(url).host;
    const outcome = respond(host, calls.length);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetchImpl };
}

const hosts = (calls: { url: string }[]) => calls.map((c) => new URL(c.url).host);

const base = { topic: "photosynthesis", difficulty: "medium", count: 3 } as const;

beforeEach(() => resetProviderCooldowns());

test("a healthy preferred provider is the only endpoint contacted", async () => {
  const { calls, fetchImpl } = recorder(() => openRouterOk());
  const result = await generateQuestionDrafts({ ...base, creds: BOTH, fetchImpl });

  assert.equal(calls.length, 1, "a working provider must never trigger a second, billed call");
  assert.equal(hosts(calls)[0], OPENROUTER_HOST);
  assert.equal(result.usedProvider, "openrouter");
  assert.equal(result.fellBackFrom, undefined);
  assert.equal(result.drafts.length, 3);
});

test("the preferred provider is honoured", async () => {
  const { calls, fetchImpl } = recorder(() => geminiOk());
  const result = await generateQuestionDrafts({
    ...base,
    creds: { ...BOTH, preferred: "gemini" },
    fetchImpl,
  });

  assert.deepEqual(hosts(calls), [GEMINI_HOST]);
  assert.equal(result.usedProvider, "gemini");
});

for (const [label, status] of [
  ["rate limit", 429],
  ["auth failure", 401],
  ["model gone", 404],
  ["bad gateway", 502],
] as const) {
  test(`falls forward past a ${label} and reports who answered`, async () => {
    const { calls, fetchImpl } = recorder((host) =>
      host === OPENROUTER_HOST ? new Response("no", { status }) : geminiOk()
    );
    const result = await generateQuestionDrafts({ ...base, creds: BOTH, fetchImpl });

    assert.deepEqual(hosts(calls), [OPENROUTER_HOST, GEMINI_HOST]);
    assert.equal(result.usedProvider, "gemini");
    assert.equal(result.fellBackFrom, "openrouter");
  });
}

test("a network throw falls forward", async () => {
  const { calls, fetchImpl } = recorder((host) =>
    host === OPENROUTER_HOST ? new Error("connection reset") : geminiOk()
  );
  const result = await generateQuestionDrafts({ ...base, creds: BOTH, fetchImpl });

  assert.equal(result.usedProvider, "gemini");
  assert.equal(calls.length, 2);
});

for (const [label, status] of [
  ["a malformed request", 400],
  ["a payload too large", 413],
] as const) {
  test(`${label} fails hard without spending a second provider's quota`, async () => {
    const { calls, fetchImpl } = recorder(() => new Response("bad", { status }));
    await assert.rejects(() => generateQuestionDrafts({ ...base, creds: BOTH, fetchImpl }));
    assert.equal(calls.length, 1, "the next provider would reject it identically, for a quota cost");
  });
}

test("a 200 with unparseable content fails hard -- the quota is already spent", async () => {
  const { calls, fetchImpl } = recorder(() => openRouterOk("this is prose, not json"));
  await assert.rejects(() => generateQuestionDrafts({ ...base, creds: BOTH, fetchImpl }));
  assert.equal(calls.length, 1);
});

test("a 200 missing the questions envelope fails hard", async () => {
  const { calls, fetchImpl } = recorder(() => openRouterOk(JSON.stringify({ items: [] })));
  await assert.rejects(() => generateQuestionDrafts({ ...base, creds: BOTH, fetchImpl }));
  assert.equal(calls.length, 1);
});

test("an embedded error in a 200 body is treated as a failure, not as content", async () => {
  const { calls, fetchImpl } = recorder((host) =>
    host === OPENROUTER_HOST
      ? new Response(JSON.stringify({ error: { message: "upstream died", code: 502 } }), { status: 200 })
      : geminiOk()
  );
  const result = await generateQuestionDrafts({ ...base, creds: BOTH, fetchImpl });
  assert.equal(result.usedProvider, "gemini");
  assert.equal(calls.length, 2);
});

test("when every provider fails, the chain stops rather than looping", async () => {
  const { calls, fetchImpl } = recorder(() => new Response("no", { status: 429 }));
  await assert.rejects(() => generateQuestionDrafts({ ...base, creds: BOTH, fetchImpl }));
  assert.equal(calls.length, 2, "one attempt per configured provider, never a retry on the same one");
});

test("with no provider configured nothing is contacted at all", async () => {
  const { calls, fetchImpl } = recorder(() => openRouterOk());
  await assert.rejects(() => generateQuestionDrafts({ ...base, creds: { v: 2 }, fetchImpl }));
  assert.equal(calls.length, 0);
});

test("a rate-limited provider is skipped while cooling, then tried again", async () => {
  let t = 1_000_000;
  const now = () => t;

  const first = recorder((host) => (host === OPENROUTER_HOST ? new Response("", { status: 429 }) : geminiOk()));
  await generateQuestionDrafts({ ...base, creds: BOTH, fetchImpl: first.fetchImpl, now });
  assert.deepEqual(hosts(first.calls), [OPENROUTER_HOST, GEMINI_HOST]);

  // Inside the cooldown window the rate-limited provider isn't retried.
  const during = recorder(() => geminiOk());
  t += 10_000;
  await generateQuestionDrafts({ ...base, creds: BOTH, fetchImpl: during.fetchImpl, now });
  assert.deepEqual(hosts(during.calls), [GEMINI_HOST], "still cooling -- don't spend another rejected call");

  // Once it expires the preferred provider recovers on its own.
  const after = recorder(() => openRouterOk());
  t += 60_000;
  await generateQuestionDrafts({ ...base, creds: BOTH, fetchImpl: after.fetchImpl, now });
  assert.deepEqual(hosts(after.calls), [OPENROUTER_HOST], "cooldown expiry is the recovery path");
});

test("a cooling provider is still tried when it is the only one left", async () => {
  let t = 1_000_000;
  const now = () => t;
  const onlyOpenRouter: AiCredentials = { v: 2, preferred: "openrouter", openrouter: "sk-or-secret" };

  const first = recorder(() => new Response("", { status: 429 }));
  await assert.rejects(() =>
    generateQuestionDrafts({ ...base, creds: onlyOpenRouter, fetchImpl: first.fetchImpl, now })
  );

  t += 1_000;
  const second = recorder(() => openRouterOk());
  const result = await generateQuestionDrafts({
    ...base,
    creds: onlyOpenRouter,
    fetchImpl: second.fetchImpl,
    now,
  });
  assert.equal(result.usedProvider, "openrouter", "refusing to try at all is worse than trying while cooling");
});

test("credentials never appear in a URL or in a thrown message", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.string({ minLength: 8 }).filter((s) => !!s.trim()),
      async (secret) => {
        resetProviderCooldowns();
        const creds: AiCredentials = { v: 2, preferred: "openrouter", openrouter: secret, gemini: secret };
        const { calls, fetchImpl } = recorder(() => new Response("denied", { status: 400 }));

        await assert.rejects(
          () => generateQuestionDrafts({ ...base, creds, fetchImpl }),
          (err: Error) => {
            assert.ok(!err.message.includes(secret), "a credential must never reach an error message");
            return true;
          }
        );
        for (const call of calls) {
          assert.ok(!call.url.includes(secret), "a credential must travel in a header, never a URL");
        }
      }
    ),
    { numRuns: 25 }
  );
});

test("every failure sequence terminates with at most one call per provider", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom(400, 401, 404, 413, 429, 500, 502, 503), { minLength: 1, maxLength: 6 }),
      async (statuses) => {
        resetProviderCooldowns();
        const { calls, fetchImpl } = recorder(
          (_host, call) => new Response("", { status: statuses[(call - 1) % statuses.length] })
        );
        await generateQuestionDrafts({ ...base, creds: BOTH, fetchImpl }).catch(() => undefined);

        assert.ok(calls.length <= 2, `made ${calls.length} calls for 2 providers`);
        assert.equal(new Set(hosts(calls)).size, calls.length, "no provider may be called twice");
      }
    ),
    { numRuns: 60 }
  );
});
