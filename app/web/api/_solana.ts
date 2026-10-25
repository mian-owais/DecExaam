import * as anchor from "@coral-xyz/anchor";
import { Connection, PublicKey } from "@solana/web3.js";
import type { Finality } from "@solana/web3.js";
import type { Decexam } from "../src/idl/decexam.js";
// Vercel's deployed Node runtime is strict ESM and requires an explicit
// import attribute for a JSON module (unlike the frontend's Vite/bundler
// build of the same file, which doesn't need one) -- confirmed via
// `ERR_IMPORT_ATTRIBUTE_MISSING` in production logs without this.
import idl from "../src/idl/decexam.json" with { type: "json" };

/**
 * A tiny, Node-safe read path into the on-chain program -- deliberately
 * separate from src/solana.ts, which reads `import.meta.env.VITE_*` (a Vite
 * build-time construct that's undefined in a plain Vercel Node function, so
 * importing that file here would throw at runtime). Only used for the one
 * thing the backend needs from chain: confirming a wallet claiming to own a
 * test listing is actually that test's on-chain authority (see
 * api/tests/[pda]/meta.ts).
 */

const unsignableWallet = {
  publicKey: PublicKey.default,
  async signTransaction() {
    throw new Error("read-only");
  },
  async signAllTransactions() {
    throw new Error("read-only");
  },
};

function readOnlyProgram(): anchor.Program<Decexam> {
  // Server-side counterpart to VITE_SOLANA_RPC_URL. Deliberately its own
  // variable, and deliberately left unset in every environment so far:
  // this path makes only a handful of teacher-initiated reads per exam,
  // so pointing it at a paid provider would spend credits for no gain
  // while the free public endpoint is nowhere near its rate limit at that
  // volume. Set SOLANA_RPC_URL to override -- required if the frontend is
  // ever moved to a cluster other than devnet, since the two must agree.
  // `RPC_ENDPOINT` is the previous name, still honoured.
  const endpoint = process.env.SOLANA_RPC_URL || process.env.RPC_ENDPOINT || "https://api.devnet.solana.com";
  // `finalized` for the same reason as the client's COMMITMENT (see
  // src/rpcConfig.ts): since Alpenglow the two levels are the same slot, so
  // the stronger one is free. Its own variable because this file
  // deliberately cannot read `import.meta.env`.
  const commitment: Finality =
    process.env.SOLANA_COMMITMENT === "confirmed" ? "confirmed" : "finalized";
  const connection = new Connection(endpoint, { commitment });
  const provider = new anchor.AnchorProvider(connection, unsignableWallet, { commitment });
  return new anchor.Program<Decexam>(idl as Decexam, provider);
}

/**
 * Per-session tallies for one creator, keyed by test PDA (base58).
 *
 * `registered` is the count of StudentRegistration accounts, which is the
 * only figure that covers both registration paths -- `join_requests` has no
 * row for a student a creator registered directly through
 * RegisterStudents.tsx, and `roll_labels` has none for a self-service one.
 * `certified` is how many students' results are in the test's published
 * results tree -- zero until the creator publishes. There are no per-student
 * certificate accounts to count: a certificate is a proof against the
 * published root, so "certified" and "published" are the same event.
 */
export type CreatorTestStats = { registered: number; certified: number };

/**
 * Every test this creator is the on-chain authority of, with how many
 * results each has published.
 *
 * `authority` is the first field after `layout_version`, so offset 9 is
 * fixed -- and it is the *only* fixed offset worth filtering on, because
 * `name` is a variable-length String and everything after it moves.
 * Filtering server-side is the point: listTestSessions (src/solana.ts)
 * fetches every session on the program and filters in JS, which an admin
 * page has no reason to repeat.
 *
 * Whole accounts are fetched, not sliced, because `results_count` sits
 * after several variable-length fields and so has no fixed offset. That is
 * a few hundred bytes per test the creator owns -- small next to the
 * program-wide registration scan this runs alongside.
 */
async function listCreatorSessions(
  program: anchor.Program<Decexam>,
  creatorWallet: string
): Promise<{ pda: string; resultsCount: number }[]> {
  const filter = program.coder.accounts.memcmp("testSessionV2");
  const resp = await program.provider.connection.getProgramAccounts(program.programId, {
    filters: [
      { memcmp: { offset: filter.offset, bytes: filter.bytes as string } },
      // 9, not 8: TestSessionV2 puts a one-byte `layout_version` ahead of
      // `authority`. The old offset would match no authority at all, so a
      // creator's tests would silently list as empty.
      { memcmp: { offset: 9, bytes: creatorWallet } },
    ],
  });

  const out: { pda: string; resultsCount: number }[] = [];
  for (const { pubkey, account } of resp) {
    try {
      // The discriminator filter above already guarantees the layout, so a
      // decode failure here means a corrupt account, not a different type:
      // skip it rather than fail the whole admin page.
      const decoded = program.coder.accounts.decode("testSessionV2", account.data) as unknown as {
        resultsCount: number;
      };
      out.push({ pda: pubkey.toBase58(), resultsCount: decoded.resultsCount });
    } catch {
      /* skip */
    }
  }
  return out;
}

/**
 * Counts, per session, in exactly two getProgramAccounts for the whole
 * program -- not per test. Both slices contain only a session pubkey, so
 * neither carries a student name, and neither has a length-prefixed field
 * left in it to mis-decode.
 *
 * Registrations reuse the {offset: 8, length: 36} slice and manual decode
 * from listAllRegistrationRefs (src/solana.ts); the roll number is read and
 * discarded rather than slicing 32, so the two stay literally the same
 * shape and a short slice is still detectable.
 *
 * Certificates are the cheap case and have no helper anywhere yet:
 * fixed 84 bytes with `test_session` at offset 8, so a 32-byte slice gives
 * certified-per-session with no PDA derivation at all. buildCreatorRosterStats
 * (src/history.ts) derives a keypair per student to get the same number,
 * which is the right trade when it also needs scores and submissions --
 * and the wrong one here, where only a count is wanted.
 */
async function tallyBySession(
  program: anchor.Program<Decexam>,
  accountName: "studentRegistration",
  sliceLength: number
): Promise<Map<string, number>> {
  const filter = program.coder.accounts.memcmp(accountName);
  const resp = await program.provider.connection.getProgramAccounts(program.programId, {
    filters: [...(filter?.offset !== undefined && filter?.bytes !== undefined ? [{ memcmp: filter }] : [])],
    dataSlice: { offset: 8, length: sliceLength },
  });

  const counts = new Map<string, number>();
  for (const { account } of resp) {
    // Short slice = the account is shorter than offset+length, i.e. not
    // really this type despite matching the discriminator. Skip rather than
    // read out of bounds.
    if (account.data.length !== sliceLength) continue;
    const session = new PublicKey(account.data.subarray(0, 32)).toBase58();
    counts.set(session, (counts.get(session) ?? 0) + 1);
  }
  return counts;
}

/**
 * Tests owned by `creatorWallet`, each with its registered/certified counts.
 *
 * Two getProgramAccounts regardless of how many tests the creator has --
 * the property worth protecting here. A per-session loop would be 3N+1
 * (see fetchSessionRosterStats's doc comment in src/rollNumber.ts, and the
 * migration away from it recorded in CreatorDashboard.tsx).
 */
export async function fetchCreatorTestStats(creatorWallet: string): Promise<Map<string, CreatorTestStats>> {
  return cachedStats(creatorWallet, () => scanCreatorTestStats(creatorWallet));
}

/**
 * Per-instance cache, the same shape api/rpc.ts uses and for the same
 * reason: serverless instances scale out and each gets its own memory, so a
 * warm one serves repeat admin loads free while a cold one re-scans. There
 * is no shared cache in this codebase to use instead -- src/chainCache.ts is
 * a module-level Map in the browser, which a Node function cannot reach.
 *
 * The TTL is minutes rather than api/rpc.ts's 5s because nothing here is on
 * a polling path: this is an admin opening a page, and a roster count that
 * is two minutes stale tells the same story as a live one. The in-flight
 * map is what stops two admins (or a double-mount) both paying for the same
 * two getProgramAccounts.
 */
const STATS_TTL_MS = 120_000;
const STATS_MAX_ENTRIES = 100;
const statsCache = new Map<string, { expiresAt: number; value: Map<string, CreatorTestStats> }>();
const statsInFlight = new Map<string, Promise<Map<string, CreatorTestStats>>>();

async function cachedStats(
  key: string,
  compute: () => Promise<Map<string, CreatorTestStats>>
): Promise<Map<string, CreatorTestStats>> {
  const hit = statsCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;

  const pending = statsInFlight.get(key);
  if (pending) return pending;

  const run = compute()
    .then((value) => {
      // Oldest-first eviction, so a long-lived instance cannot grow this
      // without bound if it is asked about many creators.
      if (statsCache.size >= STATS_MAX_ENTRIES) {
        const oldest = statsCache.keys().next();
        if (!oldest.done) statsCache.delete(oldest.value);
      }
      statsCache.set(key, { expiresAt: Date.now() + STATS_TTL_MS, value });
      return value;
    })
    .finally(() => {
      // Cleared whether it resolved or threw: a failed scan must not be
      // pinned as in-flight, or every later request waits on a dead promise.
      statsInFlight.delete(key);
    });

  statsInFlight.set(key, run);
  return run;
}

async function scanCreatorTestStats(creatorWallet: string): Promise<Map<string, CreatorTestStats>> {
  const program = readOnlyProgram();
  const [sessions, registrations] = await Promise.all([
    listCreatorSessions(program, creatorWallet),
    tallyBySession(program, "studentRegistration", 36),
  ]);

  const stats = new Map<string, CreatorTestStats>();
  for (const s of sessions) {
    stats.set(s.pda, {
      registered: registrations.get(s.pda) ?? 0,
      certified: s.resultsCount,
    });
  }
  return stats;
}

/**
 * Of the given test PDAs, the ones whose on-chain account definitively does
 * not exist any more -- a test whose creator closed it, leaving its
 * bookkeeping row behind.
 *
 * Deliberately a direct getMultipleAccountsInfo rather than "not in the set
 * fetchCreatorTestStats returned". This answer gets used to delete rows, so
 * it must be a positive confirmation that a specific account is gone, not
 * an inference from something's absence in a scan that could have been
 * filtered, truncated or served stale. `null` here means the RPC was asked
 * about this exact key and said there is nothing there.
 *
 * Chunked at 100 (the getMultipleAccounts limit) and awaited serially, the
 * same shape as getAccountsInfoChunked in src/solana.ts, so a creator with
 * hundreds of tests cannot burst a rate-limited provider.
 */
export async function findMissingSessions(testPdas: string[]): Promise<string[]> {
  if (testPdas.length === 0) return [];
  const connection = readOnlyProgram().provider.connection;
  const missing: string[] = [];
  for (let i = 0; i < testPdas.length; i += 100) {
    const chunk = testPdas.slice(i, i + 100);
    const infos = await connection.getMultipleAccountsInfo(chunk.map((p) => new PublicKey(p)));
    infos.forEach((info, j) => {
      if (info === null) missing.push(chunk[j]);
    });
  }
  return missing;
}

/** Returns the on-chain authority (base58) for a test, or null if it doesn't exist / isn't decodable. */
export async function fetchTestSessionAuthority(testPda: string): Promise<string | null> {
  try {
    const program = readOnlyProgram();
    const acc = await program.account.testSessionV2.fetch(new PublicKey(testPda));
    return (acc as unknown as { authority: PublicKey }).authority.toBase58();
  } catch {
    return null;
  }
}

/**
 * The on-chain scheduled start time (unix seconds), or null if the test
 * doesn't exist / isn't decodable. Self-service registration has no
 * separately configurable open/close window -- it's simply open until this
 * moment (see api/tests/[pda]/requests.ts), so the exam's own start_time is
 * the single source of truth for "has registration closed" rather than a
 * second, independently-set date a teacher could forget to update.
 */
export async function fetchTestSessionStartTime(testPda: string): Promise<number | null> {
  try {
    const program = readOnlyProgram();
    const acc = await program.account.testSessionV2.fetch(new PublicKey(testPda));
    return (acc as unknown as { startTime: anchor.BN }).startTime.toNumber();
  } catch {
    return null;
  }
}

/**
 * The next unused roll number for a test -- same "max existing + 1" rule
 * src/rollNumber.ts's callers use, computed here so
 * api/requests/prepare-register.ts can hand the teacher's browser correct
 * roll numbers without a second round trip through the frontend's own
 * on-chain read (which would otherwise race against this endpoint's own
 * duplicate/ownership checks).
 */
export async function fetchNextRollNumber(testPda: string): Promise<number> {
  const program = readOnlyProgram();
  const accounts = await program.account.studentRegistration.all([
    { memcmp: { offset: 8, bytes: testPda } },
  ]);
  const rollNumbers = accounts.map((a) => (a.account as unknown as { rollNumber: number }).rollNumber);
  return rollNumbers.length > 0 ? Math.max(...rollNumbers) + 1 : 1;
}
