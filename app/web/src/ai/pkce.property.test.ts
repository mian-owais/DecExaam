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
  const url = new URL(buildAuthUrl("chal", buildCallbackUrl("https://decexam.example", "abc-123_x")));
  const callback = new URL(url.searchParams.get("callback_url") ?? "");
  assert.equal(callback.origin, "https://decexam.example");
  assert.equal(callback.pathname, "/auth/callback/abc-123_x");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
});

/**
 * Regression. The nonce used to ride in the callback URL's query string,
 * which looks fine in isolation and fails in production: OpenRouter
 * appends "?code=" -- with a literal "?", not "&" -- to whatever it is
 * given, so /auth/callback?s=N came back as /auth/callback?s=N?code=C.
 * `s` then parsed as "N?code=C", the CSRF check rejected it, and `code`
 * was missing entirely. The query string belongs to OpenRouter; anything
 * of ours goes in the path.
 */
test("the callback URL has no query string of its own -- OpenRouter appends ?code=", () => {
  // Holds for *any* input: "?" is always percent-encoded.
  fc.assert(
    fc.property(fc.string(), (nonce) => {
      const raw = buildCallbackUrl("https://decexam.example", nonce);
      assert.ok(!raw.includes("?"), `callback URL must carry no query: ${raw}`);
    })
  );
});

/**
 * Over the real input domain -- the nonce is always createNonce()
 * output, i.e. base64url. Arbitrary strings are deliberately not used
 * here: "." and ".." survive encodeURIComponent and are then normalized
 * out of the path by the URL parser, which says nothing about a function
 * that only ever receives base64url.
 */
test("a real nonce survives the round trip once OpenRouter appends its code", () => {
  fc.assert(
    fc.property(
      fc.uint8Array({ minLength: 1, maxLength: 32 }).map(base64UrlEncode),
      (nonce) => {
        const raw = buildCallbackUrl("https://decexam.example", nonce);
        const returned = new URL(`${raw}?code=the-code`);
        assert.equal(returned.searchParams.get("code"), "the-code");
        assert.equal(decodeURIComponent(returned.pathname.split("/").pop() ?? ""), nonce);
      }
    )
  );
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
