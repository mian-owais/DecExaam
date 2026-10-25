/**
 * Checks accountDecode.ts against every account the program actually holds
 * on a cluster.
 *
 * Not part of `npm test`: it needs the network, and what it asserts is a
 * property of real deployed data rather than of the code alone. The unit
 * tests pin the decoder against synthetic bytes and captured accounts; this
 * answers the different question "is there anything on chain my decoder
 * mishandles".
 *
 * The deployed program still holds accounts from an earlier layout. The app
 * does not read them, so the property checked is that they are *recognised
 * and refused* -- they decode to null and are flagged as legacy -- and never
 * misread as current accounts. A wrong decode does not throw: Borsh reads
 * whatever is there and yields plausible nonsense.
 *
 *     npx tsx scripts/verifyAccountDecode.ts [--rpc <url>]
 */
import { Connection, PublicKey } from "@solana/web3.js";
import { answerKeyCommitmentV2 } from "../src/answerKey";
import {
  decodeSession,
  decodeSubmission,
  isLegacySession,
  isSession,
  isSubmission,
  sessionMemcmp,
  submissionMemcmp,
  parseSubmissionOwner,
  SUBMISSION_OWNER_SLICE,
  SUBMISSION_SESSION_OFFSET,
  MIN_TEST_SESSION_SIZE,
} from "../src/accountDecode";

import { loadLocalEnv } from "./_env.js";

// Raises the HTTP connect timeout and forces IPv4 -- see _env.ts for why
// this link needs it.
loadLocalEnv();

const rpcFlag = process.argv.indexOf("--rpc");
const RPC = rpcFlag !== -1 ? process.argv[rpcFlag + 1] : "https://api.devnet.solana.com";
const PROGRAM = new PublicKey("DExzNgkZctaxHEcCFL1haLD6QLR46pic38Uq3nwpcGJc");

const conn = new Connection(RPC, "confirmed");
console.log(`rpc     ${RPC}`);
console.log(`program ${PROGRAM.toBase58()}`);
console.log(`session floor ${MIN_TEST_SESSION_SIZE} bytes\n`);

let problems = 0;

// 1. The session filter must return only current sessions, and all decode.
const sessionFilter = sessionMemcmp();
const filtered = await conn.getProgramAccounts(PROGRAM, {
  filters: [{ memcmp: { offset: sessionFilter.offset, bytes: sessionFilter.bytes as string } }],
});
let decodedOk = 0;
for (const { pubkey, account } of filtered) {
  if (!isSession(account.data)) {
    console.log(`  MISMATCH ${pubkey.toBase58()} matched the filter but is not a session`);
    problems++;
  } else if (!decodeSession(account.data)) {
    console.log(`  UNDECODABLE ${pubkey.toBase58()} (${account.data.length} bytes)`);
    problems++;
  } else {
    decodedOk++;
  }
}
console.log(`sessions: ${filtered.length} matched filter -> decoded=${decodedOk}`);

// 2. Full scan: every account is classified one way, and superseded
//    sessions are refused rather than misread.
const all = await conn.getProgramAccounts(PROGRAM);
const tally = { session: 0, legacySession: 0, submission: 0, other: 0 };
for (const { pubkey, account } of all) {
  const flags = [isSession(account.data), isLegacySession(account.data), isSubmission(account.data)];
  if (flags.filter(Boolean).length > 1) {
    console.log(`  AMBIGUOUS ${pubkey.toBase58()} is classified as more than one kind`);
    problems++;
    continue;
  }
  if (flags[0]) tally.session++;
  else if (flags[1]) {
    tally.legacySession++;
    if (decodeSession(account.data) !== null) {
      console.log(`  LEGACY DECODED ${pubkey.toBase58()} a superseded session decoded as a current one`);
      problems++;
    }
  } else if (flags[2]) {
    tally.submission++;
    if (!decodeSubmission(account.data)) {
      console.log(`  UNDECODABLE submission ${pubkey.toBase58()}`);
      problems++;
    }
  } else tally.other++;
}
console.log(`\nfull scan of ${all.length} program accounts:`);
console.log(`  sessions        current=${tally.session}  superseded=${tally.legacySession} (refused)`);
console.log(`  submissions     current=${tally.submission}`);
console.log(`  other types     ${tally.other}  (registrations, accumulators, superseded submissions/certificates)`);

// 3. For any session whose key is revealed, the client must recompute the
//    same commitment the program verified.
//
//    This is the failure that has no recovery: the commitment is checked
//    on-chain at reveal, so if answerKey.ts and reveal_answer_key_v2.rs
//    disagree the session becomes permanently unscorable -- and only after
//    everyone has sat the paper. Unit tests pin both sides to shared
//    vectors; this checks a key that actually went through the program.
let checkedCommitments = 0;
for (const { pubkey, account } of filtered) {
  const decoded = decodeSession(account.data);
  if (!decoded || !decoded.keyRevealed) continue;

  const key = new Uint8Array(decoded.revealedAnswerKey as number[]);
  const salt = new Uint8Array(decoded.salt as number[]);
  const onChain = new Uint8Array(decoded.answerKeyCommitment as number[]);
  const recomputed = await answerKeyCommitmentV2(key, salt);

  const match = recomputed.length === onChain.length && recomputed.every((b, i) => b === onChain[i]);
  console.log(
    `\ncommitment ${pubkey.toBase58().slice(0, 10)}…: ${match ? "matches" : "MISMATCH"}` +
      ` (${key.length} question(s))`
  );
  if (!match) {
    console.log("  the client and the program disagree -- this session would be unscorable");
    problems++;
  }
  checkedCommitments++;
}
if (filtered.length > 0 && checkedCommitments === 0) {
  console.log("\ncommitment: no revealed key on chain yet to check against");
}

// 4. The roll -> candidate map must read the right bytes.
//
//    The offsets (@9 slice, @41 session, @64 roll within the slice) are
//    hand-derived from the Rust struct, and a miscount does not throw: it
//    returns a plausible-looking pubkey and roll number that are simply
//    wrong. The only independent check is a full decode of the same
//    account, which uses the IDL rather than the offsets.
const subFilter = submissionMemcmp();
let ownersChecked = 0;
for (const { pubkey: sessionKey } of filtered) {
  const slices = await conn.getProgramAccounts(PROGRAM, {
    dataSlice: SUBMISSION_OWNER_SLICE,
    filters: [
      { memcmp: { offset: subFilter.offset, bytes: subFilter.bytes as string } },
      { memcmp: { offset: SUBMISSION_SESSION_OFFSET, bytes: sessionKey.toBase58() } },
    ],
  });
  for (const { pubkey: subKey, account } of slices) {
    const owner = parseSubmissionOwner(account.data);
    if (!owner) {
      console.log(`  BAD SLICE ${subKey.toBase58()}`);
      problems++;
      continue;
    }
    const full = await conn.getAccountInfo(subKey);
    const decoded = full ? decodeSubmission(full.data) : null;
    const candidateOk = (decoded?.candidate as PublicKey | undefined)?.equals(owner.candidate);
    const rollOk = decoded?.rollNumber === owner.rollNumber;
    const sessionOk = (decoded?.testSession as PublicKey | undefined)?.equals(sessionKey);
    if (!candidateOk || !rollOk || !sessionOk) {
      console.log(`  OWNER MISMATCH ${subKey.toBase58()} candidate=${candidateOk} roll=${rollOk} session=${sessionOk}`);
      problems++;
    }
    ownersChecked++;
  }
}
console.log(
  `\nsubmission owners: ${ownersChecked} slice(s) across ${filtered.length} session(s) agree with a full decode`
);
if (ownersChecked === 0) console.log("  (no submissions on chain to check against)");

console.log(problems === 0 ? "\nOK: no account is misclassified." : `\nFAIL: ${problems} problem(s).`);
process.exit(problems === 0 ? 0 : 1);
