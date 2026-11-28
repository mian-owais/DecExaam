import { Contract, JsonRpcProvider } from "ethers";
import { decExamAbi } from "../src/evm/generated/abi.js";
// Type-only, so it is erased before Node ever resolves it: the TypeChain
// files import each other without file extensions, which the frontend's
// bundler accepts and Vercel's strict-ESM Node runtime does not.
import type { DecExam } from "../src/evm/generated/typechain/index.js";
import type { EvmNetworkName } from "../src/evm/network.js";
// Vercel's deployed Node runtime is strict ESM and requires an explicit
// import attribute for a JSON module (unlike the frontend's Vite/bundler
// build of the same file, which doesn't need one) -- confirmed via
// `ERR_IMPORT_ATTRIBUTE_MISSING` in production logs without this.
import deployments from "../src/evm/generated/deployments.json" with { type: "json" };
import { parseSessionId, parseWallet } from "./_ids.js";

/**
 * A tiny, Node-safe read path into the DecExam contract -- deliberately
 * separate from src/evm/config.ts, which reads `import.meta.env.VITE_*` (a
 * Vite build-time construct that's undefined in a plain Vercel Node
 * function, so importing that file here would throw at runtime). Used for
 * the few things the backend needs from chain: confirming a wallet claiming
 * to own a test is actually that session's on-chain authority (see
 * api/tests/[pda]/meta.ts), the exam's start time, the next free roll
 * number, and the admin page's per-creator tallies.
 *
 * It also cannot import src/evm/network.ts or contract.ts, Node-safe though
 * they are: network.ts imports deployments.json without the attribute above,
 * and both use extensionless relative imports. So the chain table below is a
 * second copy of the two fields this file needs from `NETWORKS`, and the
 * deployment is read from the same generated JSON. `satisfies` keeps the
 * keys in step with `EvmNetworkName`; the values must be kept in step by
 * hand, and a wrong chain id fails loudly (ethers refuses a provider whose
 * chain does not match) rather than reading the wrong contract.
 */
const SERVER_NETWORKS = {
  localhost: { label: "Local Hardhat node", chainId: 31337, rpcUrl: "http://127.0.0.1:8545" },
  fuji: { label: "Avalanche Fuji Testnet", chainId: 43113, rpcUrl: "https://api.avax-test.network/ext/bc/C/rpc" },
} satisfies Record<EvmNetworkName, { label: string; chainId: number; rpcUrl: string }>;

/**
 * Server-side counterpart to VITE_EVM_NETWORK. Its own variable because
 * this file deliberately cannot read `import.meta.env` -- and the two must
 * agree, or the backend checks authority on a chain the browser is not
 * writing to. Anything unrecognised falls back to fuji rather than throwing,
 * so a typo cannot quietly point production at a developer's local node.
 */
function serverNetwork(): EvmNetworkName {
  return process.env.EVM_NETWORK === "localhost" ? "localhost" : "fuji";
}

/**
 * One calls-per-batch ceiling for everything below. ethers coalesces calls
 * made in the same tick into a single JSON-RPC batch, which is what turns
 * "one getSession per test" into a handful of HTTP requests -- but public
 * endpoints cap how many calls one batch may carry, so it is held well
 * under ethers' default of 100.
 */
const RPC_BATCH_SIZE = 20;

/** Rows per `getRoster` / `getSessionIdsByAuthority` page: one `eth_call` each. */
const PAGE_SIZE = 200;

let cached: { key: string; exam: DecExam } | null = null;

function readOnlyExam(): DecExam {
  const name = serverNetwork();
  const network = SERVER_NETWORKS[name];
  // Server-side counterpart to VITE_EVM_RPC_URL. Unset in every environment
  // so far: this path makes only a handful of teacher-initiated reads per
  // exam, so the free public endpoint is nowhere near its rate limit at
  // that volume. The same variable is the upstream of api/rpc.ts, so
  // setting it to a provider URL moves both.
  const rpcUrl = process.env.EVM_RPC_URL || network.rpcUrl;

  // Per warm instance, and keyed on what it was built from so a test (or a
  // redeploy with new variables) never reads through a stale provider.
  const key = `${name}|${rpcUrl}`;
  if (cached?.key === key) return cached.exam;

  const deployment = (deployments as Record<string, { address: string } | undefined>)[String(network.chainId)];
  if (!deployment) {
    throw new Error(
      `DecExam is not deployed on ${network.label} (chain ${network.chainId}). ` +
        `Deploy it from evm/ so src/evm/generated/deployments.json records the address, or set EVM_NETWORK.`
    );
  }

  // `staticNetwork` skips a chain-id probe before every call. No signer:
  // nothing here can write.
  const provider = new JsonRpcProvider(rpcUrl, network.chainId, {
    staticNetwork: true,
    batchMaxCount: RPC_BATCH_SIZE,
  });
  const exam = new Contract(deployment.address, decExamAbi, provider) as unknown as DecExam;
  cached = { key, exam };
  return exam;
}

/** `fn` over `items`, RPC_BATCH_SIZE at a time, so each slice is one JSON-RPC batch. */
async function mapInBatches<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += RPC_BATCH_SIZE) {
    // Awaited serially, slice by slice, so a creator with hundreds of tests
    // cannot burst a rate-limited provider.
    out.push(...(await Promise.all(items.slice(i, i + RPC_BATCH_SIZE).map(fn))));
  }
  return out;
}

/**
 * Per-session tallies for one creator, keyed by session id (lowercase
 * `0x` + 64 hex).
 *
 * `registered` is the session's own `submissionsCount`, which is the only
 * figure that covers both registration paths -- `join_requests` has no
 * row for a student a creator registered directly through
 * RegisterStudents.tsx, and `roll_labels` has none for a self-service one.
 * It is read from the session rather than `rosterCount` because the roster
 * shrinks when a creator reclaims candidate records after the exam, and a
 * finished test listing "0 registered" beside its results would be wrong.
 * `certified` is how many students' results are in the test's published
 * results tree -- zero until the creator publishes. There are no
 * per-student certificate records to count: a certificate is a proof
 * against the published root, so "certified" and "published" are the same
 * event.
 */
export type CreatorTestStats = { registered: number; certified: number };

/**
 * Tests owned by `creatorWallet`, each with its registered/certified counts.
 *
 * The contract keeps a per-authority index, so this is a count, a page or
 * two of ids, and one `getSession` per test -- batched, so the HTTP request
 * count grows with tests/RPC_BATCH_SIZE, not with tests. Nothing here
 * depends on how many students or how many other creators there are.
 */
export async function fetchCreatorTestStats(creatorWallet: string): Promise<Map<string, CreatorTestStats>> {
  // Keyed lowercase, so the same creator asked for under two spellings of
  // their address shares one cache entry and one scan.
  const wallet = parseWallet(creatorWallet);
  // Not an address at all -- a `creators` row left over from before the
  // move to an EVM chain. It owns nothing here, which is an answer, not an
  // error.
  if (!wallet) return new Map();
  return cachedStats(wallet, () => scanCreatorTestStats(wallet));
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
 * scan.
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
  const exam = readOnlyExam();
  const total = Number(await exam.sessionCountByAuthority(creatorWallet));

  const offsets: number[] = [];
  for (let offset = 0; offset < total; offset += PAGE_SIZE) offsets.push(offset);
  const pages = await mapInBatches(offsets, (offset) => exam.getSessionIdsByAuthority(creatorWallet, offset, PAGE_SIZE));
  const ids = pages.flat();

  const sessions = await mapInBatches(ids, (id) => exam.getSession(id));

  const stats = new Map<string, CreatorTestStats>();
  for (const s of sessions) {
    // The per-authority index keeps the id of a session its creator has
    // since closed; `exists` is false for those. They are not tests any
    // more, so they are left out -- which is also what lets the admin
    // page's "on chain but not recorded" list stay free of closed ones.
    if (!s.exists) continue;
    stats.set(s.sessionId.toLowerCase(), {
      registered: Number(s.submissionsCount),
      certified: Number(s.resultsCount),
    });
  }
  return stats;
}

/**
 * Of the given session ids, the ones the contract positively reports as
 * closed -- a test whose creator retired it with `closeSession`, leaving
 * its bookkeeping row behind.
 *
 * Deliberately `closed === true`, not `exists === false`. This answer gets
 * used to delete rows, so it must be a positive confirmation that a
 * specific session is gone, not an inference from something's absence.
 * "Does not exist" is also what every id reads as when EVM_NETWORK points
 * at the wrong chain or the contract has been redeployed to a new address,
 * and in both of those the right number of rows to delete is zero. The
 * contract sets `closed` only in `closeSession`, so it cannot be true by
 * accident.
 *
 * The same reasoning covers an id that is not a session id at all (a row
 * written before the move to an EVM chain): it cannot be asked about, so
 * it is not reported, and stays until someone removes it on purpose.
 *
 * Batched and awaited serially (see mapInBatches), so a creator with
 * hundreds of tests cannot burst a rate-limited provider.
 */
export async function findMissingSessions(testPdas: string[]): Promise<string[]> {
  const candidates = testPdas.filter((p) => parseSessionId(p) !== null);
  if (candidates.length === 0) return [];
  const exam = readOnlyExam();
  const sessions = await mapInBatches(candidates, (id) => exam.getSession(id));
  // Returned as the caller spelled them, since they are used straight back
  // as keys into the caller's own rows.
  return candidates.filter((_, i) => sessions[i].closed && !sessions[i].exists);
}

/**
 * The session as the contract reports it, or null if there is no such
 * session (never created, or closed) or it could not be read.
 *
 * `getSession` does not revert for an unknown id -- it returns a view with
 * `exists: false` -- so anything caught here is the RPC or the
 * configuration, not the id. It is logged for that reason: the callers turn
 * null into "not the on-chain authority", and without a log line a
 * misconfigured EVM_NETWORK would look exactly like every creator being
 * refused.
 */
async function readSession(testPda: string) {
  const sessionId = parseSessionId(testPda);
  if (!sessionId) return null;
  try {
    const session = await readOnlyExam().getSession(sessionId);
    return session.exists ? session : null;
  } catch (err) {
    console.error(`Could not read session ${sessionId} from chain:`, err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Returns the on-chain authority for a test as a **lowercase** `0x`
 * address, or null if the session doesn't exist / couldn't be read.
 *
 * Lowercase because every wallet this API holds -- the teacher session's,
 * and each `created_by_wallet` -- is stored that way (see api/_ids.ts),
 * while the chain hands back the mixed-case checksummed form. Compare with
 * `sameWallet` regardless.
 */
export async function fetchTestSessionAuthority(testPda: string): Promise<string | null> {
  const session = await readSession(testPda);
  return session ? session.authority.toLowerCase() : null;
}

/**
 * The on-chain scheduled start time (unix seconds), or null if the test
 * doesn't exist / couldn't be read. Self-service registration has no
 * separately configurable open/close window -- it's simply open until this
 * moment (see api/tests/[pda]/requests.ts), so the exam's own startTime is
 * the single source of truth for "has registration closed" rather than a
 * second, independently-set date a teacher could forget to update.
 */
export async function fetchTestSessionStartTime(testPda: string): Promise<number | null> {
  const session = await readSession(testPda);
  return session ? Number(session.startTime) : null;
}

/**
 * The next unused roll number for a test -- same "max existing + 1" rule
 * src/rollNumber.ts's callers use, computed here so
 * api/requests/prepare-register.ts can hand the teacher's browser correct
 * roll numbers without a second round trip through the frontend's own
 * on-chain read (which would otherwise race against this endpoint's own
 * duplicate/ownership checks).
 *
 * The maximum, not the count: `removeStudent` frees a roll number and moves
 * the roster's last row into the gap, so a roster of three can hold rolls
 * 1, 2 and 7. Unlike the readers above this one throws on an RPC failure
 * rather than answering 1, because 1 is a real answer that would collide
 * with a seat already taken.
 */
export async function fetchNextRollNumber(testPda: string): Promise<number> {
  const sessionId = parseSessionId(testPda);
  if (!sessionId) throw new Error(`not a session id: ${testPda}`);
  const exam = readOnlyExam();
  const total = Number(await exam.rosterCount(sessionId));

  const offsets: number[] = [];
  for (let offset = 0; offset < total; offset += PAGE_SIZE) offsets.push(offset);
  const pages = await mapInBatches(offsets, (offset) => exam.getRoster(sessionId, offset, PAGE_SIZE));

  let max = 0;
  for (const page of pages) {
    for (const entry of page) max = Math.max(max, Number(entry.rollNumber));
  }
  return max + 1;
}
