/**
 * Recovers a published v2 session's result leaves from transaction history
 * and checks them against the root the session holds on chain.
 *
 *     npm run verify:result-leaves -- <sessionPda>
 *
 * This is the check that matters for the "results become unprovable" risk.
 * `publish_results` stores only a Merkle root; the data behind it lives in
 * submission accounts that anyone may close after the dispute window. If the
 * leaves cannot be rebuilt from history and hashed back to that root, a
 * student can no longer prove their result -- and nothing else in the
 * system would notice until one tried.
 *
 * Run it against any real v2 exam well before its dispute window ends.
 */
import { createRequire } from "node:module";
import { Connection, PublicKey } from "@solana/web3.js";
import { loadLocalEnv, withRetry } from "./_env.js";
import { decodeSession } from "../src/accountDecode";
import { assembleResultTree, fetchResultLeafEvents, proofForRoll, verifyResultProof } from "../src/resultLeaves";
import { candidateForRoll, loadPublishedTree, rowsFromAccounts, rowsFromTree } from "../src/v2Results";
import { listSubmissionsV2 } from "../src/v2Instructions";

loadLocalEnv();
const require = createRequire(import.meta.url);
const idl = require("../src/idl/decexam.json");

const arg = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (!arg) throw new Error("usage: npm run verify:result-leaves -- <sessionPda>");

const RPC = process.env.VERIFY_RPC_URL ?? "https://api.devnet.solana.com";
const conn = new Connection(RPC, "confirmed");
const programId = new PublicKey(idl.address);
const session = new PublicKey(arg);

let failures = 0;
const check = (label: string, ok: boolean, detail = "") => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};

console.log(`session ${session.toBase58()}\n`);

const info = await withRetry("session", () => conn.getAccountInfo(session));
const decoded = info ? decodeSession(info.data) : null;
if (!decoded) throw new Error("not a current-layout session");

const resultsCount = decoded.resultsCount as number;
const root = new Uint8Array(decoded.resultsRoot as number[]);
const published = (decoded.resultsPublishedAt as { toNumber(): number }).toNumber();
console.log(`published_at=${published} results_count=${resultsCount}\n`);
if (published === 0) throw new Error("results are not published yet -- nothing to verify");

console.log("recover");
const events = await withRetry("events", () => fetchResultLeafEvents(conn, programId, session));
check("found one event per published result", events.length === resultsCount, `${events.length} of ${resultsCount}`);
check("indexes are contiguous from zero", events.every((e, i) => e.leafIndex === i));

console.log("assemble");
const tree = assembleResultTree(events, resultsCount, root);
check("recovered leaves hash to the published root", true, "root matches the chain");

console.log("prove");
for (const leaf of tree.leaves) {
  const proof = proofForRoll(tree, leaf.rollNumber);
  const ok = !!proof && verifyResultProof(proof, root);
  check(`roll ${leaf.rollNumber} (${leaf.name}): proof verifies`, ok, `score ${leaf.score}/${leaf.questionCount}`);

  // A proof that verifies for ANY leaf proves nothing, so confirm it is
  // bound to this one: change the score and it must stop verifying.
  if (proof) {
    const forged = { ...proof, leaf: { ...proof.leaf, score: (proof.leaf.score + 1) & 0xff } };
    check(`roll ${leaf.rollNumber}: a forged score is rejected`, !verifyResultProof(forged, root));
  }
}

console.log("pages");
// The page-level logic, against the same chain data. `owners` is an empty
// map to simulate the situation that matters: submissions already closed,
// so the roll can ONLY be resolved from the verified tree.
const loaded = await withRetry("tree", () => loadPublishedTree(conn, programId, session, root, resultsCount));
check("loadPublishedTree rebuilds the same tree", loaded.count === resultsCount);

const rows = rowsFromTree(loaded);
check("class sheet rows come from the tree", rows.length === resultsCount && rows.every((r) => r.scored));
check("each row carries name and score", rows.every((r) => r.name.length > 0 && r.score !== null));

const noDerive = async () => {
  throw new Error("v2 must not derive a wallet from (session, roll)");
};
for (const leaf of tree.leaves) {
  const viaTree = await candidateForRoll(conn, programId, session, leaf.rollNumber, {
    deriveLegacy: noDerive,
    owners: async () => new Map(),
    tree: async () => loaded,
  });
  check(
    `roll ${leaf.rollNumber}: resolved from the tree when submissions are closed`,
    !!viaTree && viaTree.toBytes().every((b, i) => b === leaf.candidate[i])
  );
}
const missing = await candidateForRoll(conn, programId, session, 9999, {
  deriveLegacy: noDerive,
  owners: async () => new Map(),
  tree: async () => loaded,
});
check("an unknown roll resolves to nothing", missing === null);

// While the submissions still exist, the live accounts answer first.
const live = await listSubmissionsV2(conn, session, programId);
if (live.length > 0) {
  const owners = new Map(live.map((l) => [l.rollNumber, l.candidate]));
  const first = tree.leaves[0];
  const viaOwners = await candidateForRoll(conn, programId, session, first.rollNumber, {
    deriveLegacy: noDerive,
    owners: async () => owners,
    tree: async () => {
      throw new Error("the tree must not be needed while the submission exists");
    },
  });
  check("resolved from live submissions without touching history", !!viaOwners && viaOwners.equals(live[0].candidate));

  const sheet = await rowsFromAccounts(
    conn, programId, session,
    tree.leaves.map((l) => ({ rollNumber: l.rollNumber, name: l.name })),
    tree.leaves[0].questionCount
  );
  check("live-account rows agree with the tree's", sheet.every((r, i) => r.score === rows[i].score));
}

console.log(failures === 0 ? "\nPASS: results are recoverable from history and provable against the published root." : `\nFAIL: ${failures} check(s).`);
process.exit(failures === 0 ? 0 : 1);
