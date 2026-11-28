/**
 * The app's connection to the DecExam contract: one shared provider, one
 * read-only contract handle, and the helpers every page uses to read a
 * test, send a transaction and explain a failure.
 *
 * This is the EVM successor of solana.ts. What it no longer has is as
 * much the point as what it has:
 *
 *   - no PDAs. A test is a `bytes32` session id (`sessionIdFor`); a
 *     student's paper is looked up by (session id, address) or (session
 *     id, roll number) through the contract's own views.
 *   - no account scans. `getProgramAccounts` is replaced by paged views
 *     (`listTestSessions`, rollNumber.ts's roster reads).
 *   - no blockhashes, durable nonces or priority fees. A transaction is
 *     sent, and either its receipt arrives or it does not.
 *   - no rent. The creator pays gas; nothing is locked and nothing is
 *     refunded.
 *
 * Vite-only: it reads the active network from `evm/config.ts`. Anything
 * that must also run under Node (tests, scripts) takes the contract and
 * the network as arguments instead of importing this file; see
 * examResults.ts for the pattern.
 */

import { Interface, JsonRpcProvider, getAddress, toQuantity, type Log, type Signer } from "ethers";
import { DEC_EXAM_ADDRESS, DEC_EXAM_DEPLOY_BLOCK, EVM_NETWORK, MAX_STUDENT_FUND_WEI } from "./evm/config";
import { decExam, readProvider, type DecExam } from "./evm/contract";
import { computeSessionId, isSessionId, normalizeSessionId } from "./evm/encoding";
import { fetchSessions } from "./evm/batching";
import { explorerAddressUrl as networkAddressUrl, explorerTxUrl } from "./evm/network";
import { decExamAbi } from "./evm/generated/abi";
import { devWalletAllowed } from "./evm/signers";
import { WEI_PER_AVAX } from "./avax";
import {
  sameAddress,
  toSessionAccount,
  type SessionStatus,
  type TestSessionAccount,
} from "./sessionShape";

export { EVM_NETWORK, DEC_EXAM_ADDRESS, DEC_EXAM_DEPLOY_BLOCK, MAX_STUDENT_FUND_WEI };
export { isSessionId, normalizeSessionId };
export type { DecExam };

/** True only for a build pointed at a developer's own Hardhat node. */
export const IS_LOCALHOST = devWalletAllowed(EVM_NETWORK);

/** Ticker of the chain's native currency, for labels. */
export const NATIVE_SYMBOL = EVM_NETWORK.currency.symbol;

/**
 * The single provider every read in the app shares, and the one student
 * and dev wallets send through. A browser wallet sends through its own
 * provider instead, but is switched to this same chain on connect.
 *
 * Two settings differ on a local node, both because it mines instantly:
 *
 *   - ethers discovers a mined transaction by polling. Four seconds, its
 *     default, is two Avalanche blocks and an eternity locally, so the
 *     interval is shortened to suit each.
 *   - ethers answers an identical read made within 250ms from memory. On
 *     a real network a transaction takes longer than that to confirm, so
 *     a read after a write is always fresh. Locally the write is mined
 *     before the cache entry expires, and the page would re-read its own
 *     stale answer; the cache is switched off there.
 */
export const provider: JsonRpcProvider = IS_LOCALHOST
  ? new JsonRpcProvider(EVM_NETWORK.rpcUrl, EVM_NETWORK.chainId, { staticNetwork: true, cacheTimeout: -1 })
  : readProvider(EVM_NETWORK);
provider.pollingInterval = IS_LOCALHOST ? 500 : 2_000;

/**
 * The contract bound to `provider`: every view, callable with no wallet
 * connected, so results and certificates work for spectators too.
 * Anything that sends a transaction needs `examFor(signer)` instead.
 */
export const readExam: DecExam = decExam(EVM_NETWORK, provider);

/** The contract bound to a signer: the connected wallet's, or a student's derived one. */
export function examFor(signer: Signer): DecExam {
  return decExam(EVM_NETWORK, signer);
}

/**
 * The block span every event query starts from. Nothing was emitted
 * before the contract existed, and one `eth_getLogs` call may cover at
 * most `maxLogRange` blocks (2048 on Fuji's public RPC).
 */
export const LOG_RANGE = { fromBlock: DEC_EXAM_DEPLOY_BLOCK, maxLogRange: EVM_NETWORK.maxLogRange } as const;

export async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    combined.set(part, offset);
    offset += part.length;
  }
  const digest = await crypto.subtle.digest("SHA-256", combined);
  return new Uint8Array(digest);
}

/* ------------------------------------------------------------------ */
/* Session ids                                                         */
/* ------------------------------------------------------------------ */

/**
 * The id of the test `authority` creates with `testId`, computed offline
 * so the creator's browser knows it before the transaction lands (the
 * paper key and answer key are stored under it first). The contract
 * derives the same value in `sessionIdOf`; the chain id and contract
 * address are part of it, so an id never names a test on another
 * deployment.
 */
export function sessionIdFor(authority: string, testId: bigint | number): string {
  return computeSessionId(EVM_NETWORK.chainId, DEC_EXAM_ADDRESS, authority, testId);
}

/**
 * A route's `:pda` parameter as a canonical session id, or null if it is
 * not one. The parameter kept its name; what it holds is now `0x` + 64
 * hex.
 */
export function parseSessionId(value: string | null | undefined): string | null {
  return isSessionId(value) ? value.toLowerCase() : null;
}

/** A checksummed address, or null if `value` is not one. */
export function parseAddress(value: string | null | undefined): string | null {
  try {
    return value ? getAddress(value) : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Reads                                                               */
/* ------------------------------------------------------------------ */

/** One test, or null if the id was never created or the test has been closed. */
export async function fetchSession(sessionId: string): Promise<TestSessionAccount | null> {
  return toSessionAccount(await readExam.getSession(sessionId));
}

/**
 * Runs async tasks with at most `limit` in flight at once, instead of
 * firing every one of them in parallel via a bare `.forEach`/`Promise.all`.
 * Still fires independently per task (a caller's own `.then()` still runs
 * as soon as *that* task finishes, not gated on the others) -- this only
 * caps how many are in flight at once, it doesn't serialize them.
 */
export function runWithConcurrency<T>(items: T[], limit: number, task: (item: T) => Promise<void>): void {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      await task(item).catch(() => {
        // Each task is responsible for handling/logging its own failure --
        // this only exists so one rejection can't stop the worker from
        // picking up the next item.
      });
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, worker);
  void Promise.all(workers);
}

/** As `runWithConcurrency`, but awaited, and with each task's result kept in order. */
async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export type SessionEntry = { sessionId: string; account: TestSessionAccount };

/**
 * Every open test on the contract, newest start time first -- the list
 * behind the student-facing "pick a test" page and both creator views.
 *
 * Read through the contract's paged `getSessions` view rather than a
 * scan, so it is one call per fifty tests. Closed tests are skipped: the
 * contract returns them as `exists == false`. Callers cache the result
 * for 60s (chainCache.ts).
 */
export async function listTestSessions(): Promise<SessionEntry[]> {
  const views = await fetchSessions(readExam);
  const sessions: SessionEntry[] = [];
  for (const view of views) {
    const account = toSessionAccount(view);
    if (account) sessions.push({ sessionId: account.sessionId, account });
  }
  return sessions.sort((a, b) => b.account.startTime - a.account.startTime);
}

/** How a given wallet relates to a test: it created it, it is one of its configured signers, or neither. */
export type SessionRole = "authority" | "signer";

/**
 * The wallet's role on a session, or null if it has none.
 *
 * Shared by Home and the dashboard so the two can never disagree about
 * which tests belong on a creator's list: a wallet added to someone
 * else's test as a signer must see it, since approving that test is the
 * one thing it was added to do. Compared case-insensitively, because a
 * wallet may hand back its address in either case.
 */
export function sessionRoleFor(account: TestSessionAccount, wallet: string): SessionRole | null {
  if (sameAddress(account.authority, wallet)) return "authority";
  return account.signers.some((s) => sameAddress(s, wallet)) ? "signer" : null;
}

/**
 * The lowercase status name the UI branches on ("created", "unlocked",
 * "ended", "completed"). The account already carries it in that form;
 * this stays so call sites read as they always have.
 */
export function statusLabel(status: SessionStatus): SessionStatus {
  return status;
}

/** Native balance of an address, in wei. */
export function balanceOf(address: string): Promise<bigint> {
  return provider.getBalance(address);
}

/**
 * The most a transaction sent now would pay per unit of gas, in wei: the
 * EIP-1559 fee cap ethers would sign with (twice the base fee plus the
 * tip), or the legacy gas price where the node offers nothing else.
 */
export async function currentFeePerGas(): Promise<bigint> {
  const fees = await provider.getFeeData();
  return fees.maxFeePerGas ?? fees.gasPrice ?? 0n;
}

/**
 * Adds `amountWei` (100 AVAX by default) to an address on a local Hardhat
 * node, by setting its balance directly. Throws on any other network:
 * there the only faucet is the public one (https://core.app/tools/testnet-faucet).
 *
 * `hardhat_setBalance` rather than a transfer from a dev account, so it
 * never competes for a nonce with a dev wallet that may be mid-send.
 */
export async function localFaucet(address: string, amountWei: bigint = 100n * WEI_PER_AVAX): Promise<void> {
  if (!IS_LOCALHOST) throw new Error(`there is no built-in faucet on ${EVM_NETWORK.label}`);
  const balance = await provider.getBalance(address);
  await provider.send("hardhat_setBalance", [address, toQuantity(balance + amountWei)]);
}

/** Where to get test AVAX on a public testnet, or null where the question does not arise. */
export const PUBLIC_FAUCET_URL: string | null = EVM_NETWORK.name === "fuji" ? "https://core.app/tools/testnet-faucet" : null;

/**
 * The time the contract will see, in Unix seconds.
 *
 * The contract judges every deadline by `block.timestamp`, so the chain's
 * clock is the one that matters, and on a real network the latest block's
 * timestamp is it: a student's device clock is not evidence of anything.
 *
 * A local Hardhat node is different in two ways. It mines only when a
 * transaction arrives, so its latest block can be minutes old; and its
 * clock may have been moved forward (`evm_increaseTime`), so the wall
 * clock is not it either. What it will stamp on the *next* block is
 * exactly what a transaction sent now would see, and the node reports
 * that as the timestamp of its pending block. That is read raw, because
 * ethers refuses to parse a block with no number yet.
 */
export async function chainTime(): Promise<number> {
  if (IS_LOCALHOST) {
    try {
      const pending = (await provider.send("eth_getBlockByNumber", ["pending", false])) as { timestamp?: string } | null;
      const timestamp = pending?.timestamp ? Number(BigInt(pending.timestamp)) : NaN;
      if (Number.isSafeInteger(timestamp) && timestamp > 0) return timestamp;
    } catch {
      // Fall through to the latest block.
    }
  }
  const block = await provider.getBlock("latest");
  if (!block) throw new Error("the network returned no latest block");
  return block.timestamp;
}

/**
 * The last block whose timestamp is at or before `timestamp`, found by
 * binary search (about 25 `eth_getBlockByNumber` calls on a chain with
 * tens of millions of blocks). Never below the contract's deploy block.
 *
 * It exists to bound event queries. A log search has to be walked in
 * windows of `maxLogRange` blocks, and a test's results were emitted in a
 * narrow span of blocks that its own timestamps locate; without this a
 * certificate page would walk every window since the contract was
 * deployed.
 */
export async function lastBlockAtOrBefore(timestamp: number): Promise<number> {
  let low = DEC_EXAM_DEPLOY_BLOCK;
  let high = Math.max(low, await provider.getBlockNumber());
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const block = await provider.getBlock(mid);
    // A node that cannot produce a block it just counted is behind a load
    // balancer; treat the gap as "too new" and keep searching below it.
    if (block && block.timestamp <= timestamp) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * The block span a published test's `ResultLeafAppended` logs lie in:
 * from the block the exam started in to the block results were published
 * in. Scoring cannot begin before the exam window has opened and closed,
 * and no leaf is appended after `publishResults`.
 *
 * Falls back to the whole deployment for a test that is not published
 * yet, where the upper bound is still moving.
 */
export async function resultLogRange(
  session: Pick<TestSessionAccount, "startTime" | "resultsPublishedAt">
): Promise<{ fromBlock: number; toBlock?: number; maxLogRange: number }> {
  if (session.resultsPublishedAt === 0) return { ...LOG_RANGE };
  const [fromBlock, toBlock] = await Promise.all([
    lastBlockAtOrBefore(session.startTime),
    lastBlockAtOrBefore(session.resultsPublishedAt),
  ]);
  return { fromBlock, toBlock: Math.max(fromBlock, toBlock), maxLogRange: LOG_RANGE.maxLogRange };
}

/* ------------------------------------------------------------------ */
/* Audit log                                                           */
/* ------------------------------------------------------------------ */

/** The ten events the contract emits, by their Solidity names. */
export const SESSION_EVENT_NAMES = [
  "SessionInitialized",
  "SessionUnlocked",
  "ContentKeyRevealed",
  "AnswerKeyRevealed",
  "StudentRegistered",
  "StudentRemoved",
  "SessionClosed",
  "ResultLeafAppended",
  "ResultsPublished",
  "CandidateClosed",
] as const;

export type SessionEventName = (typeof SESSION_EVENT_NAMES)[number];

export type DecodedSessionEvent = {
  name: SessionEventName;
  /**
   * The event's arguments by name. Integers that fit a JS number are
   * numbers, larger ones decimal strings; addresses and byte fields are
   * `0x` strings; arrays are arrays of the same.
   */
  data: Record<string, unknown>;
  txHash: string;
  blockNumber: number;
  /** Position within the block, so two events in one transaction keep their order. */
  logIndex: number;
  /** Unix seconds of the block, or null if the node would not return it. */
  blockTime: number | null;
};

const eventInterface = new Interface(decExamAbi);

/** An event argument as something JSON, a CSV cell and React can all render. */
function plainValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(value)
      : value.toString();
  }
  if (Array.isArray(value)) return value.map(plainValue);
  return value;
}

/** How many log windows, and how many block-timestamp reads, run at once. */
const LOG_WINDOW_CONCURRENCY = 4;
const BLOCK_TIME_CONCURRENCY = 8;

async function logsInWindows(topics: (string | null)[], fromBlock: number, toBlock: number): Promise<Log[]> {
  const windows: [number, number][] = [];
  for (let from = fromBlock; from <= toBlock; from += LOG_RANGE.maxLogRange) {
    windows.push([from, Math.min(toBlock, from + LOG_RANGE.maxLogRange - 1)]);
  }
  const pages = await mapPool(windows, LOG_WINDOW_CONCURRENCY, ([from, to]) =>
    provider.getLogs({ address: DEC_EXAM_ADDRESS, topics, fromBlock: from, toBlock: to })
  );
  return pages.flat();
}

/**
 * A session's full on-chain history: every event of all ten kinds the
 * contract has emitted for it, newest first. Used by the creator-only
 * audit log (AuditLog.tsx).
 *
 * Every DecExam event carries the session id as its first indexed
 * argument, so one topic filter (`[any event, this session]`) finds them
 * all; nothing has to be dug out of transaction logs. The search is
 * walked from the contract's deploy block in `maxLogRange` windows, a few
 * at a time. Pass `fromBlock` when a later floor is known.
 */
export async function fetchSessionEvents(
  sessionId: string,
  opts: { fromBlock?: number; toBlock?: number } = {}
): Promise<DecodedSessionEvent[]> {
  const fromBlock = Math.max(DEC_EXAM_DEPLOY_BLOCK, opts.fromBlock ?? DEC_EXAM_DEPLOY_BLOCK);
  // At least `fromBlock`, so a stale head can never produce an empty range.
  const toBlock = opts.toBlock ?? Math.max(fromBlock, await provider.getBlockNumber());
  const logs = await logsInWindows([null, normalizeSessionId(sessionId)], fromBlock, toBlock);

  const blockNumbers = [...new Set(logs.map((l) => l.blockNumber))];
  const times = await mapPool(blockNumbers, BLOCK_TIME_CONCURRENCY, (n) =>
    provider
      .getBlock(n)
      .then((b) => b?.timestamp ?? null)
      .catch(() => null)
  );
  const timeByBlock = new Map(blockNumbers.map((n, i) => [n, times[i]]));

  const events: DecodedSessionEvent[] = [];
  for (const log of logs) {
    const parsed = eventInterface.parseLog({ topics: [...log.topics], data: log.data });
    if (!parsed || !(SESSION_EVENT_NAMES as readonly string[]).includes(parsed.name)) continue;
    const data: Record<string, unknown> = {};
    parsed.fragment.inputs.forEach((input, i) => {
      data[input.name] = plainValue(parsed.args[i]);
    });
    events.push({
      name: parsed.name as SessionEventName,
      data,
      txHash: log.transactionHash,
      blockNumber: log.blockNumber,
      logIndex: log.index,
      blockTime: timeByBlock.get(log.blockNumber) ?? null,
    });
  }
  return events.sort((a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex);
}

/* ------------------------------------------------------------------ */
/* Errors and sending                                                  */
/* ------------------------------------------------------------------ */

// Both live in Node-safe modules so they can be tested without a browser;
// re-exported here because this is where pages import them from.
export { chainErrorCode, describeError, isUserRejection } from "./chainErrors";
export {
  assertBatchLanded,
  sendChunks,
  sendTx,
  type BatchPhase,
  type BatchProgress,
  type BatchSendResult,
  type ChunkOutcome,
  type ChunkStatus,
  type SentTransaction,
} from "./txDriver";

/* ------------------------------------------------------------------ */
/* Display                                                             */
/* ------------------------------------------------------------------ */

/**
 * A link to a transaction on the network's block explorer, or null where
 * there is none (a local node). Callers render the hash without a link
 * in that case.
 */
export function explorerUrl(txHash: string): string | null {
  return explorerTxUrl(EVM_NETWORK, txHash);
}

/** As `explorerUrl`, for an address. */
export function explorerAddressUrl(address: string): string | null {
  return networkAddressUrl(EVM_NETWORK, address);
}

export { avaxNumber, formatAvax, shortenHex, WEI_PER_AVAX } from "./avax";
