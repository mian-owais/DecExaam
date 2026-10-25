import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { createHash, pbkdf2Sync } from "node:crypto";
import { Keypair, PublicKey } from "@solana/web3.js";
import { deriveStudentKeypair, rollNumberBytes, rosterPdaFor } from "./studentKeypair";
import { EXAM_KEY_DOMAIN, EXAM_KEY_ITERATIONS, normalizeExamCode } from "./examCode";

/**
 * Every student wallet is addressed by this derivation. If it moves,
 * funding goes to accounts nobody can reach -- so these pin the exact
 * construction against an independent implementation, not just the shape.
 */

const SESSION = new PublicKey("E2d7FbBkzfUyFgHR3hHNXdU9L3YP2yCAerd9Acs2SeiR");
const CODE = "0123-4567-89AB-CDEF";

test("derivation matches PBKDF2 over the documented salt exactly", async () => {
  for (const roll of [0, 1, 21, 65_535, 4_294_967_295]) {
    const salt = createHash("sha256")
      .update(Buffer.concat([Buffer.from(EXAM_KEY_DOMAIN), SESSION.toBuffer(), rollNumberBytes(roll)]))
      .digest();
    const seed = pbkdf2Sync(normalizeExamCode(CODE), salt, EXAM_KEY_ITERATIONS, 32, "sha256");
    const expected = Keypair.fromSeed(new Uint8Array(seed));
    const actual = await deriveStudentKeypair(SESSION, roll, CODE);
    assert.equal(actual.publicKey.toBase58(), expected.publicKey.toBase58(), `roll ${roll}`);
  }
});

test("roll numbers are little-endian u32", () => {
  assert.deepEqual([...rollNumberBytes(1)], [1, 0, 0, 0]);
  assert.deepEqual([...rollNumberBytes(21)], [21, 0, 0, 0]);
  assert.deepEqual([...rollNumberBytes(256)], [0, 1, 0, 0]);
});

test("the derivation is deterministic and distinct per roll", async () => {
  const a = await deriveStudentKeypair(SESSION, 21, CODE);
  const b = await deriveStudentKeypair(SESSION, 21, CODE);
  const c = await deriveStudentKeypair(SESSION, 22, CODE);
  assert.equal(a.publicKey.toBase58(), b.publicKey.toBase58());
  assert.notEqual(a.publicKey.toBase58(), c.publicKey.toBase58());
});

test("the same roll in a different session is a different student", async () => {
  const other = new PublicKey("11111111111111111111111111111112");
  const a = await deriveStudentKeypair(SESSION, 21, CODE);
  const b = await deriveStudentKeypair(other, 21, CODE);
  assert.notEqual(a.publicKey.toBase58(), b.publicKey.toBase58());
});

test("roll numbers in a session do not collide", async () => {
  // PBKDF2 is deliberately slow, so a handful rather than a whole class.
  const seen = new Map<string, number>();
  for (let roll = 0; roll < 6; roll += 1) {
    const kp = await deriveStudentKeypair(SESSION, roll, CODE);
    const key = kp.publicKey.toBase58();
    assert.equal(seen.has(key), false, `roll ${roll} collided with ${seen.get(key)}`);
    seen.set(key, roll);
  }
});

test("roster PDAs are deterministic and roll-specific", () => {
  const programId = new PublicKey("DExzNgkZctaxHEcCFL1haLD6QLR46pic38Uq3nwpcGJc");
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 100_000 }), (roll) => {
      const once = rosterPdaFor(SESSION, roll, programId);
      const twice = rosterPdaFor(SESSION, roll, programId);
      assert.equal(once.toBase58(), twice.toBase58());
      assert.notEqual(once.toBase58(), rosterPdaFor(SESSION, roll + 1, programId).toBase58());
    })
  );
});
