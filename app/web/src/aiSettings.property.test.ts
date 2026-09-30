import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { parseAiCredentials } from "./aiSettings";

/**
 * v1 stored the Gemini key as a bare string at `decexam:ai-settings`.
 * These tests exist because getting the migration wrong logs every
 * pre-multi-provider creator out of a feature they had working, with no
 * error to explain it.
 */

test("a legacy bare key string is carried forward as the Gemini key", () => {
  assert.deepEqual(parseAiCredentials("AIzaSyExampleKey123"), {
    v: 2,
    gemini: "AIzaSyExampleKey123",
  });
});

test("an all-digit legacy key is not lost to JSON.parse succeeding", () => {
  // "12345" parses fine as a number, so a bare try/parse/return would
  // silently drop it. The parser requires an *object* before trusting it.
  assert.deepEqual(parseAiCredentials("12345"), { v: 2, gemini: "12345" });
});

test("a v2 object round-trips", () => {
  const stored = JSON.stringify({ v: 2, preferred: "openrouter", openrouter: "sk-or-x", gemini: "AIza-y" });
  assert.deepEqual(parseAiCredentials(stored), {
    v: 2,
    preferred: "openrouter",
    openrouter: "sk-or-x",
    gemini: "AIza-y",
  });
});

test("empty and missing values give empty credentials", () => {
  for (const raw of [null, "", "   "]) {
    assert.deepEqual(parseAiCredentials(raw), { v: 2 });
  }
});

test("migration is idempotent", () => {
  const once = parseAiCredentials("AIzaLegacy");
  const twice = parseAiCredentials(JSON.stringify(once));
  assert.deepEqual(twice, once);
});

test("an unrecognised preferred value is dropped rather than trusted", () => {
  const stored = JSON.stringify({ v: 2, preferred: "hackerprovider", gemini: "k" });
  assert.deepEqual(parseAiCredentials(stored), { v: 2, gemini: "k" });
});

test("non-string credential fields are dropped, not coerced", () => {
  const stored = JSON.stringify({ v: 2, gemini: 42, openrouter: { nested: true } });
  assert.deepEqual(parseAiCredentials(stored), { v: 2 });
});

test("arbitrary input never throws and always yields usable credentials", () => {
  fc.assert(
    fc.property(fc.string(), (raw) => {
      const creds = parseAiCredentials(raw);
      assert.equal(creds.v, 2);
      assert.ok(creds.gemini === undefined || typeof creds.gemini === "string");
      assert.ok(creds.openrouter === undefined || typeof creds.openrouter === "string");
      assert.ok(
        creds.preferred === undefined || creds.preferred === "gemini" || creds.preferred === "openrouter"
      );
    })
  );
});

test("any non-empty non-JSON string is treated as a Gemini key", () => {
  fc.assert(
    fc.property(
      fc.string({ minLength: 1 }).filter((s) => {
        if (!s.trim()) return false;
        try {
          const p: unknown = JSON.parse(s);
          return !p || typeof p !== "object";
        } catch {
          return true;
        }
      }),
      (key) => {
        assert.equal(parseAiCredentials(key).gemini, key);
      }
    )
  );
});
