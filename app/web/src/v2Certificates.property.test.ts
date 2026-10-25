// Offline tests for v2Certificates.ts: a v2 "certificate" is a proof, not an
// account, so looking one up means finding the student in the verified tree.
//
// Fixtures are REAL, captured from a published devnet session: the
// session account itself (so the layout, camelCase fields and published
// root are exactly what the program wrote) and its two score events.
//
// Run with: npx tsx --test src/v2Certificates.property.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey, type Connection } from "@solana/web3.js";
import { decodeProgramEvent } from "./accountDecode.ts";
import { assembleResultTree, type LeafEvent } from "./resultLeaves.ts";
import { leafHash, publishedRootFromLeaves } from "./merkleResults.ts";
import { lookupV2Certificate } from "./v2Certificates.ts";

const SESSION_ACCOUNT_BASE64 = "Kj/5JN8GdZUCKB+tbgIO+959WO6nrfVNBese1xqN8QmTV+X1BC8iWdQoH61uAg773n1Y7qet9U0F6x7XGo3xCZNX5fUELyJZ1AwAAAB2MiBsaWZlY3ljbGUBAAAAKB+tbgIO+959WO6nrfVNBese1xqN8QmTV+X1BC8iWdQBAQEBP8zcagAAAAABA/AAAAAAAAAAAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQERAAAAc3RvcmU6Ly9saWZlY3ljbGWfT7aPPh2sgiAvmqWBzgu/H3Zd8OmsPIxX4g9oWrq47QQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEAbxwH1L9lcSUJFfV7FM7RoypNpbPzlLPWHmY6CWgkFouAwAAAAABAgEJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQOAUQEAAgACAMxT0Qzw9ixTZMWwNVrI43FtzhasGpVYtufQcifRZj6Ll83cagAAAAD9";
const FIXTURE = {
  session: "F1Kohh66w8upNVqAYiLGYjvGTKgDmZa4dEQm7mbMR2tM",
  resultsCount: 2,
  rootHex: "cc53d10cf0f62c5364c5b0355ac8e3716dce16ac1a9558b6e7d07227d1663e8b",
  eventInstructionData: [
    "5EWlLlHLmh3L5bMpiCDx0NAY4UymBtDu67mBeBeAutXRXwEq2MFOU4wUwgMPPykGAAABAAAAKOZpiP418O8MG27uH1jYEMXF7cSW6mSjeGvhEdrPmrIJAAAAU3R1ZGVudCAxAwMBrgADAAAAAAECAwAAAK4ArgCuAA==",
    "5EWlLlHLmh3L5bMpiCDx0NAY4UymBtDu67mBeBeAutXRXwEq2MFOU4wUwgMPPykGAQACAAAA12UzkfqEyW3QyjNANz5E8eyc5wNjcffKAT+D+4LosmMJAAAAU3R1ZGVudCAyAQMB8AADAAAAAAD/AwAAAPAA8AAAAA=="
  ],
};

const SESSION = new PublicKey(FIXTURE.session);
const PROGRAM = new PublicKey("DExzNgkZctaxHEcCFL1haLD6QLR46pic38Uq3nwpcGJc");
const root = new Uint8Array(Buffer.from(FIXTURE.rootHex, "hex"));

function eventFrom(b64: string): LeafEvent {
  const raw = Buffer.from(b64, "base64");
  const d = decodeProgramEvent(raw.subarray(8).toString("base64"))!.data as {
    testSession: PublicKey; leafIndex: number; rollNumber: number; candidate: PublicKey; name: string;
    score: number; questionCount: number; attempted: boolean; timeTaken: number;
    answers: Uint8Array | number[]; timestamps: number[];
  };
  return {
    leafIndex: d.leafIndex, testSession: d.testSession.toBytes(), candidate: d.candidate.toBytes(),
    rollNumber: d.rollNumber, name: d.name, questionCount: d.questionCount, score: d.score,
    attempted: d.attempted, timeTaken: d.timeTaken, answers: new Uint8Array(d.answers),
    timestamps: Array.from(d.timestamps, Number),
  };
}

const events = FIXTURE.eventInstructionData.map(eventFrom).sort((a, b) => a.leafIndex - b.leafIndex);
const tree = assembleResultTree(events, FIXTURE.resultsCount, root);

const accountData = Buffer.from(SESSION_ACCOUNT_BASE64, "base64");
const conn = (data: Buffer | null) =>
  ({ getAccountInfo: async () => (data ? { data } : null) }) as unknown as Connection;
const loadTree = async () => tree;

test("a published v2 student's certificate is read from the verified proof", async () => {
  const got = await lookupV2Certificate(conn(accountData), PROGRAM, SESSION, 1, loadTree);
  assert.equal(got.kind, "ok");
  if (got.kind !== "ok") return;
  assert.equal(got.name, "Student 1");
  assert.equal(got.score, 3);
  assert.equal(got.questionCount, 3);
  assert.equal(got.rollNumber, 1);
  assert.equal(got.testName, "v2 lifecycle");
  assert.ok(got.candidate.equals(new PublicKey(events[0].candidate)));
  assert.ok(got.issuedAt > 1_700_000_000, "issuedAt is the publication time, in unix seconds");
});

test("each student gets their own result, not a neighbour's", async () => {
  const [a, b] = await Promise.all([1, 2].map((r) => lookupV2Certificate(conn(accountData), PROGRAM, SESSION, r, loadTree)));
  assert.ok(a.kind === "ok" && b.kind === "ok");
  if (a.kind !== "ok" || b.kind !== "ok") return;
  assert.deepEqual([a.score, b.score], [3, 1]);
  assert.deepEqual([a.name, b.name], ["Student 1", "Student 2"]);
});

test("a roll that is not in the tree has no certificate", async () => {
  const got = await lookupV2Certificate(conn(accountData), PROGRAM, SESSION, 99, loadTree);
  assert.equal(got.kind, "no-such-roll");
});

/**
 * The tree is supplied by the caller, so the lookup has to refuse one whose
 * LEAVES are not what the session published -- a stale cache, or a
 * substituted tree. A forgery that is internally consistent (every hash
 * recomputed, its own root rebuilt) still has a different root from the
 * one on chain, and must be rejected on exactly that ground.
 *
 * (An earlier version of this test changed only the tree's `publishedRoot`
 * field and expected a rejection. The lookup never reads that field -- it
 * verifies against the root the SESSION holds, which is the correct thing
 * to do -- so the test was asserting something the code rightly does not
 * do. A forged tree has to have forged leaves.)
 */
test("a tree with different leaves from what the session published is not vouched for", async () => {
  const forgedEvents = events.map((e) => (e.rollNumber === 2 ? { ...e, score: 3 } : e));
  const forgedHashes = forgedEvents.map(leafHash);
  const forgedTree = {
    leaves: forgedEvents,
    hashes: forgedHashes,
    count: forgedEvents.length,
    // Self-consistent: its own root, rebuilt from its own leaves.
    publishedRoot: publishedRootFromLeaves(forgedHashes),
  };
  assert.notDeepEqual(Array.from(forgedTree.publishedRoot), Array.from(root), "the forgery has its own root");

  await assert.rejects(
    () => lookupV2Certificate(conn(accountData), PROGRAM, SESSION, 2, async () => forgedTree),
    /does not verify against the published root/,
    "student 2 was given a perfect score in the forged tree"
  );
});

test("a session that has not published has nothing to certify", async () => {
  // Same account, with results_published_at zeroed. The field sits near the
  // end: results_published_at (8) then bump (1).
  const unpublished = Buffer.from(accountData);
  unpublished.fill(0, unpublished.length - 9, unpublished.length - 1);
  const got = await lookupV2Certificate(conn(unpublished), PROGRAM, SESSION, 1, loadTree);
  assert.equal(got.kind, "not-published");
});

/**
 * An unreadable session says nothing about whether the student has a
 * result, so it must be reported as unavailable -- never as "no such
 * certificate". A session from the superseded layout is flagged so the page
 * can say why.
 */
test("a missing or superseded session is unavailable rather than 'no such roll'", async () => {
  assert.deepEqual(await lookupV2Certificate(conn(null), PROGRAM, SESSION, 1, loadTree), {
    kind: "unavailable",
    legacy: false,
  });

  const legacy = Buffer.concat([Buffer.from("fb43019f2b909fdb", "hex"), Buffer.alloc(400)]);
  assert.deepEqual(await lookupV2Certificate(conn(legacy), PROGRAM, SESSION, 1, loadTree), {
    kind: "unavailable",
    legacy: true,
  });
});
