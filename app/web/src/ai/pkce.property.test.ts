import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fc from "fast-check";
import {
  base64UrlEncode,
  buildAuthUrl,
  buildCallbackUrl,
  createChallenge,
  createNonce,
  createVerifier,
  exchangeCodeForKey,
} from "./pkce";

const B64URL = /^[A-Za-z0-9_-]*$/;

test("base64url output is URL-safe and unpadded", () => {
  fc.assert(
    fc.property(fc.uint8Array(), (bytes) => {
      const encoded = base64UrlEncode(bytes);
      assert.match(encoded, B64URL, `"${encoded}" contains characters that are unsafe in a URL`);
      assert.ok(!encoded.includes("="), "padding must be stripped");
    })
  );
});

test("base64url round-trips through a reference decoder", () => {
  fc.assert(
    fc.property(fc.uint8Array(), (bytes) => {
      const decoded = Buffer.from(base64UrlEncode(bytes), "base64url");
      assert.deepEqual(new Uint8Array(decoded), bytes);
    })
  );
});

test("a verifier is 43 base64url chars -- inside RFC 7636's 43..128", () => {
  for (let i = 0; i < 20; i += 1) {
    const verifier = createVerifier();
    assert.equal(verifier.length, 43);
    assert.match(verifier, B64URL);
  }
});

test("verifiers and nonces do not repeat", () => {
  const verifiers = new Set(Array.from({ length: 200 }, () => createVerifier()));
  const nonces = new Set(Array.from({ length: 200 }, () => createNonce()));
  assert.equal(verifiers.size, 200);
  assert.equal(nonces.size, 200);
});

test("the challenge is base64url(sha256(verifier))", async () => {
  for (const verifier of ["abc", createVerifier(), createVerifier()]) {
    const expected = createHash("sha256").update(verifier).digest("base64url");
    assert.equal(await createChallenge(verifier), expected);
  }
});

test("the challenge is deterministic", async () => {
  const verifier = createVerifier();
  assert.equal(await createChallenge(verifier), await createChallenge(verifier));
});

/**
 * The point of PKCE: the authorize URL may carry the challenge but must
 * never carry the secret it was derived from.
 */
test("the auth URL carries the challenge and never the verifier", async () => {
  const verifier = createVerifier();
  const challenge = await createChallenge(verifier);
  const url = buildAuthUrl(challenge, buildCallbackUrl("https://decexam.example", "nonce-1"));

  assert.ok(url.includes(encodeURIComponent(challenge)) || url.includes(challenge));
  assert.ok(!url.includes(verifier), "the verifier must never leave the browser in a URL");
  assert.ok(url.startsWith("https://openrouter.ai/auth?"));
});

test("the callback URL round-trips its origin, path and nonce", () => {
  const url = new URL(buildAuthUrl("chal", buildCallbackUrl("https://decexam.example", "n/o nce")));
  const callback = new URL(url.searchParams.get("callback_url") ?? "");
  assert.equal(callback.origin, "https://decexam.example");
  assert.equal(callback.pathname, "/auth/callback");
  assert.equal(callback.searchParams.get("s"), "n/o nce");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
});

test("the code exchange sends the verifier in the body, never the URL", async () => {
  const seen: { url: string; body: string }[] = [];
  const fetchImpl = (async (input: unknown, init?: { body?: unknown }) => {
    seen.push({ url: String(input), body: String(init?.body ?? "") });
    return new Response(JSON.stringify({ key: "sk-or-issued" }), { status: 200 });
  }) as unknown as typeof globalThis.fetch;

  const key = await exchangeCodeForKey("the-code", "the-verifier", fetchImpl);

  assert.equal(key, "sk-or-issued");
  assert.equal(seen.length, 1);
  assert.ok(!seen[0].url.includes("the-verifier"));
  assert.deepEqual(JSON.parse(seen[0].body), {
    code: "the-code",
    code_verifier: "the-verifier",
    code_challenge_method: "S256",
  });
});

test("a response without a usable key is an error, not a stored empty string", async () => {
  for (const body of ["{}", JSON.stringify({ key: "" }), JSON.stringify({ key: 7 }), "not json"]) {
    const fetchImpl = (async () => new Response(body, { status: 200 })) as unknown as typeof globalThis.fetch;
    await assert.rejects(() => exchangeCodeForKey("c", "v", fetchImpl));
  }
});

test("a rejected exchange throws an unprefixed actionable message", async () => {
  const fetchImpl = (async () => new Response("nope", { status: 403 })) as unknown as typeof globalThis.fetch;
  await assert.rejects(
    () => exchangeCodeForKey("c", "v", fetchImpl),
    (err: Error) => {
      // House convention: the thrower gives a bare message and the UI
      // layer adds "error:", which is what log.tsx derives toast tone
      // from. A message that prefixes itself would render as "error:
      // error: ...".
      assert.ok(!/^error:/i.test(err.message), `message must not prefix itself: "${err.message}"`);
      assert.ok(err.message.trim().length > 0);
      return true;
    }
  );
});
