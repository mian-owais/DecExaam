import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { describeError } from "./errors";

/**
 * Regression: a student mid-exam saw the literal string "failed to load
 * question paper:" and nothing after it, repeating every few seconds.
 * The cause was legible in that absence -- every `crypto.subtle`
 * rejection is a DOMException whose `message` is "", so the one word
 * that identified the failure ("OperationError") was being dropped on
 * the floor by `err.message`.
 *
 * The contract these pin: describeError never returns something empty,
 * because callers interpolate it after a colon.
 */

test("an empty-message error falls back to its name", () => {
  const err = new Error("");
  err.name = "OperationError";
  assert.equal(describeError(err), "OperationError");
});

test("a WebCrypto-shaped DOMException is described, not blanked", () => {
  // Node exposes DOMException; this is the exact shape crypto.subtle rejects with.
  const err = new DOMException("", "OperationError");
  assert.equal(describeError(err), "OperationError");
});

test("a normal message is still preferred over the name", () => {
  assert.equal(describeError(new Error("not found in storage: store://abc")), "not found in storage: store://abc");
});

test("null and undefined do not render as the words null/undefined", () => {
  assert.equal(describeError(null), "unknown error");
  assert.equal(describeError(undefined), "unknown error");
});

test("an object with no prototype is described instead of throwing", () => {
  // String() on this throws TypeError -- and describeError runs inside
  // catch blocks, where throwing would escalate a handled failure into
  // an unhandled one.
  const weird = Object.create(null) as unknown;
  assert.equal(describeError(weird), "unknown error");
});

test("a whitespace-only message is treated as no message at all", () => {
  const err = new Error("   ");
  err.name = "OperationError";
  assert.equal(describeError(err), "OperationError");
});

test("a thrown empty string does not render as nothing", () => {
  assert.equal(describeError(""), "unknown error");
  assert.equal(describeError("   "), "unknown error");
});

test("never returns a blank string, whatever it is handed", () => {
  fc.assert(
    fc.property(
      fc.oneof(
        fc.string(),
        fc.integer(),
        fc.constant(null),
        fc.constant(undefined),
        fc.string().map((m) => new Error(m)),
        fc.string().map((n) => {
          const e = new Error("");
          e.name = n;
          return e;
        }),
        fc.record({ a: fc.string() })
      ),
      (thrown) => {
        const described = describeError(thrown);
        assert.equal(typeof described, "string");
        // Deliberately not interpolating `thrown` into this message: a
        // null-prototype object throws on String(), and the template
        // literal is evaluated eagerly even when the assertion passes.
        assert.ok(described.trim().length > 0, "describeError returned a blank string");
      }
    )
  );
});
