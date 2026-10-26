import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import {
  ComputeBudgetProgram,
  Connection,
  LAMPORTS_PER_SOL,
  NONCE_ACCOUNT_LENGTH,
  NonceAccount,
  PublicKey,
  SystemProgram,
  Transaction,
  type AccountInfo,
  type Signer,
  type SignatureStatus,
  type TransactionInstruction,
  type VersionedTransaction,
} from "@solana/web3.js";
import type { Decexam } from "./idl/decexam";
import { createFailoverFetch } from "./rpcFailover";
import idl from "./idl/decexam.json";
import type { TestSessionAccount } from "./hooks";
import { decodeSession, sessionMemcmp } from "./accountDecode";
import {
  CLUSTER,
  IS_LOCALNET,
  PUBLIC_DEVNET_RPC_URL,
  COMMITMENT,
  FALLBACK_RPC_URL,
  RPC_URL,
  SUPPORTS_AIRDROP,
  WS_URL,
  explorerClusterQuery,
} from "./rpcConfig";

/**
 * Read from the IDL rather than hardcoded separately -- a hardcoded literal
 * here would risk drifting from whatever's actually deployed, and PDAs
 * derived from the wrong program ID point at accounts that don't exist
 * (`AccountNotInitialized`) even though the program itself is invoked
 * correctly, since Anchor's own client-side account auto-resolution (e.g.
 * in `initializeTestSession`) already reads the program ID from this same
 * IDL. Reading it once here keeps every PDA helper in this file consistent
 * with that.
 *
 * `./idl/decexam.json` and `./idl/decexam.ts` are committed *copies* of
 * `anchor build`'s output (`target/idl/`, `target/types/` -- gitignored,
 * and outside this deployable app/web directory anyway), kept in sync by
 * hand: re-copy both after any program rebuild whose schema changed before
 * the next frontend deploy.
 */
export const PROGRAM_ID = new PublicKey(idl.address);

/**
 * The single Connection every read, write and Anchor provider in the app
 * shares -- including `useConnection()`, which SolanaProviders wires to
 * this exact object rather than letting ConnectionProvider construct a
 * second one. Two Connections would mean two WebSocket subscriptions to
 * the same cluster and two different sets of options, which is how the
 * `wsEndpoint` and timeout below came to apply to only half the app.
 *
 * The endpoint itself comes from rpcConfig.ts and nowhere else; see that
 * file for the environment variables and their precedence.
 *
 * `wsEndpoint` is passed only when explicitly configured. web3.js
 * otherwise derives it correctly for both shapes that matter -- a local
 * validator (8899 -> 8900, its own port+1 convention) and a hosted
 * provider on 443 (scheme swap only) -- whereas the previous hardcoded
 * `ws://127.0.0.1:8900` default silently pointed a deployed build's
 * subscriptions at the viewer's own machine unless a second variable was
 * remembered.
 *
 * `fetch` is the primary/fallback failover described in rpcFailover.ts,
 * installed here so it covers every call in the app -- including the ones
 * made inside Anchor and inside `confirmTransaction`, which this codebase
 * never routes by hand. WebSocket subscriptions are not covered.
 *
 * web3.js's default confirmTransactionInitialTimeout is 30s -- too tight
 * for a public RPC under load, where a transaction can land well after
 * that but this Connection gives up and reports "not confirmed" anyway
 * even though it actually succeeded.
 */
// Always installed, even with no fallback configured: the second argument
// being null means "no second endpoint", but the per-request deadline
// inside still applies. A hung endpoint with nowhere to fail over to
// should surface as an error, not as a page that waits forever.
const rpcFailover = createFailoverFetch(RPC_URL, FALLBACK_RPC_URL ?? null);

/** Counters for the primary/fallback split -- see rpcFailover.ts. `usingFallback` is always false when none is configured. */
export const rpcFailoverStats = rpcFailover.stats;

export const connection = new Connection(RPC_URL, {
  commitment: COMMITMENT,
  ...(WS_URL ? { wsEndpoint: WS_URL } : {}),
  fetch: rpcFailover.fetch,
  confirmTransactionInitialTimeout: 60_000,
});

/**
 * The minimal shape AnchorProvider actually needs to sign with -- matches
 * `useAnchorWallet()`'s return type from `@solana/wallet-adapter-react`.
 * (Anchor's own top-level `Wallet` type points at its Node-only class, which
 * requires a `payer: Keypair` we don't have for a real connected wallet, so
 * we define the shape ourselves rather than importing that type.)
 */
export type SigningWallet = {
  publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
  signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>;
};

/** Never actually asked to sign -- only used to build a Program for reads. */
const unsignableWallet: SigningWallet = {
  publicKey: PublicKey.default,
  async signTransaction() {
    throw new Error("read-only wallet cannot sign transactions");
  },
  async signAllTransactions() {
    throw new Error("read-only wallet cannot sign transactions");
  },
};

/**
 * A Program that can fetch/poll account state without any wallet
 * connected, so the session status card works for spectators too.
 * Actions (anything that sends a transaction) need `programFor` instead.
 */
export const readOnlyProgram: Program<Decexam> = new anchor.Program<Decexam>(
  idl as Decexam,
  new anchor.AnchorProvider(connection, unsignableWallet, { commitment: COMMITMENT })
);

/**
 * `getMultipleAccounts` caps at 100 keys per request and
 * `getSignatureStatuses` at 256, and @solana/web3.js passes whatever array
 * it's given straight through to the RPC (it does not slice for you). A
 * batch big enough to exceed either limit therefore fails outright rather
 * than degrading -- so every call site in this file goes through these
 * instead of calling the raw methods.
 *
 * Slices are awaited *serially*, not `Promise.all`'d: the whole point is to
 * avoid the burst that a rate-limited RPC provider rejects.
 */
const MAX_ACCOUNTS_PER_CALL = 100;
const MAX_SIGNATURES_PER_CALL = 256;

export async function getAccountsInfoChunked(keys: PublicKey[]): Promise<(AccountInfo<Buffer> | null)[]> {
  const out: (AccountInfo<Buffer> | null)[] = [];
  for (let i = 0; i < keys.length; i += MAX_ACCOUNTS_PER_CALL) {
    out.push(...(await connection.getMultipleAccountsInfo(keys.slice(i, i + MAX_ACCOUNTS_PER_CALL))));
  }
  return out;
}

async function getStatusesChunked(
  signatures: string[],
  searchTransactionHistory: boolean
): Promise<(SignatureStatus | null)[]> {
  const out: (SignatureStatus | null)[] = [];
  for (let i = 0; i < signatures.length; i += MAX_SIGNATURES_PER_CALL) {
    const slice = signatures.slice(i, i + MAX_SIGNATURES_PER_CALL);
    out.push(...(await connection.getSignatureStatuses(slice, { searchTransactionHistory })).value);
  }
  return out;
}


/**
 * Routes Anchor's `.rpc()` through the same send/confirm driver the batch
 * path uses, instead of `AnchorProvider`'s default.
 *
 * Anchor's own `sendAndConfirm` calls `connection.confirmTransaction`,
 * which gives up after `confirmTransactionInitialTimeout` (60s here) and
 * reports "Transaction was not confirmed in 60.00 seconds. It is unknown if
 * it succeeded or failed" -- a message that is *literally true and totally
 * useless*, because it conflates four different situations: the
 * transaction was dropped, it's merely slow, our polling missed it, or it
 * genuinely failed. It also sends exactly once and never rebroadcasts, and
 * with no priority fee attached a congested cluster has every reason to
 * drop it.
 *
 * `sendSignedBatch` fixes all of that in one place: a real priority bid, a
 * rebroadcast loop, block-height-based expiry (the only correct signal for
 * "this can no longer land"), and a final history-searching status sweep
 * before it will admit defeat -- and it distinguishes `failed` from
 * `unknown` rather than lumping them together.
 *
 * The wallet is asked to sign exactly once, ever. The previous version
 * retried by re-running Anchor's whole fetch-blockhash -> sign -> send
 * sequence, which meant a fresh wallet popup per attempt.
 */
class DriverAnchorProvider extends anchor.AnchorProvider {
  constructor(
    conn: Connection,
    wallet: SigningWallet,
    opts: anchor.web3.ConfirmOptions,
    private readonly priorityFloor: number
  ) {
    super(conn, wallet, opts);
  }

  async sendAndConfirm(tx: Transaction, signers?: Signer[]): Promise<string> {
    const price = await resolvePriorityPrice(this.priorityFloor);
    // Price only, no explicit unit limit: these are one-off instructions of
    // wildly different weight (initializing a 120-question session vs
    // ending a test), and this path has no preflight measurement to size a
    // limit from. Guessing too low is fatal, while omitting it only means
    // the fee is billed against the default limit -- a few thousand extra
    // lamports on a single transaction, which is the cheap side to err on.
    tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: price }));

    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
    tx.recentBlockhash = blockhash;
    tx.feePayer = this.wallet.publicKey;

    // Wallet first, extra signers after -- the same order AnchorProvider
    // itself uses. Reversed, a wallet whose signTransaction calls
    // `Transaction.sign()` (which *replaces* the signature list rather than
    // adding to it) silently discards the extra signatures, and the
    // transaction is then rejected for a missing signature at send time.
    const signed = await this.wallet.signTransaction(tx);
    if (signers?.length) signed.partialSign(...signers);
    const [outcome] = await sendSignedBatch([signed], [1], { kind: "blockhash", lastValidBlockHeight });

    if (outcome.status === "landed" && outcome.signature) return outcome.signature;
    if (outcome.status === "unknown" && outcome.signature) {
      throw new Error(
        `this transaction has not confirmed yet and may still land -- do not simply retry it, as that could ` +
          `duplicate the action. Check ${outcome.signature} in Solana Explorer first, then reload this page.`
      );
    }
    throw outcome.error ?? new Error("transaction failed");
  }
}

/**
 * Builds a Program that signs via the connected wallet.
 *
 * `priorityFloor` defaults to the creator bid; student actions in TakeTest
 * pay out of the small balance their exam wallet was funded with, so
 * `programForStudent` passes the lower student floor instead.
 */
export function programFor(wallet: SigningWallet, priorityFloor = PRIORITY_FLOOR_CREATOR): Program<Decexam> {
  const provider = new DriverAnchorProvider(connection, wallet, { commitment: COMMITMENT }, priorityFloor);
  return new anchor.Program<Decexam>(idl as Decexam, provider);
}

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

/**
 * Airdrops go through Solana's own public devnet endpoint rather than
 * `connection`: commercial RPC providers disable `requestAirdrop` as an
 * abuse-prone method even on devnet, so a build pointed at one would fail
 * here specifically while every other call worked fine. Against a local
 * validator this is the same instance everything else talks to, since
 * that has its own always-succeeds faucet.
 *
 * Keyed off the cluster, not off "is an endpoint configured" as it was
 * before -- that older test read a configured mainnet URL as devnet and
 * would have sent airdrop requests to a faucet that cannot serve them.
 */
const airdropConnection = IS_LOCALNET
  ? connection
  : new Connection(PUBLIC_DEVNET_RPC_URL, { commitment: COMMITMENT });

export async function airdrop(pubkey: PublicKey, sol = 5): Promise<void> {
  if (!SUPPORTS_AIRDROP) {
    throw new Error("Airdrops don't exist on mainnet -- fund this wallet from an exchange or another wallet.");
  }
  const sig = await airdropConnection.requestAirdrop(pubkey, sol * LAMPORTS_PER_SOL);
  const latest = await airdropConnection.getLatestBlockhash();
  await airdropConnection.confirmTransaction({ signature: sig, ...latest });
}

/* ------------------------------------------------------------------ */
/* PDAs                                                                */
/* ------------------------------------------------------------------ */

export function testSessionPda(authority: PublicKey, testId: anchor.BN): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("session"), authority.toBuffer(), testId.toArrayLike(Buffer, "le", 8)],
    PROGRAM_ID
  )[0];
}

export function submissionPda(testSession: PublicKey, candidate: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("submission"), testSession.toBuffer(), candidate.toBuffer()],
    PROGRAM_ID
  )[0];
}

/**
 * The results accumulator. One per session, created by `open_results` and
 * closed by `publish_results`, so it exists only between those two.
 */
export function resultsPda(testSession: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("results"), testSession.toBuffer()],
    PROGRAM_ID
  )[0];
}

/**
 * There is deliberately no certificate PDA. A certificate is a Merkle
 * inclusion proof against `TestSession.results_root` (see
 * merkleResults.ts), which is what removes the per-student rent that could
 * never be reclaimed. If you find yourself wanting one, you want
 * `resultsPda` and a proof.
 */

/**
 * Runs async tasks with at most `limit` in flight at once, instead of
 * firing every one of them in parallel via a bare `.forEach`/`Promise.all`.
 * Built for CreatorDashboard.tsx's per-session roster-stats fetch: each
 * one makes its own `getProgramAccounts`-backed RPC call
 * (`listRegistrations`), and a creator with a dozen-plus sessions was
 * bursting a dozen-plus of those simultaneously on page load -- exactly
 * the kind of spike a rate-limited RPC provider rejects with "Bad
 * request, please try again later" (seen in practice on a mobile
 * connection, where round-trips are slower and the burst overlaps more).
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
        // Each task is responsible for handling/logging its own failure
        // (see fetchSessionRosterStats callers) -- this only exists so one
        // rejection can't stop the worker from picking up the next item.
      });
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, worker);
  void Promise.all(workers);
}

/**
 * Every TestSession on-chain, newest first -- used by the student-facing
 * "pick a session to join" list.
 *
 * Deliberately doesn't use `program.account.testSession.all()`: that
 * decodes every matching account inline with no error handling, so a
 * single account whose on-chain byte layout predates a program upgrade
 * (a schema change like adding a field) breaks the *entire* list. Worse
 * than a clean throw, too -- Borsh decoding a size-mismatched account can
 * misread a length-prefixed field (a Vec/String) as a garbage huge number
 * and hang trying to consume it, so a try/catch around decode alone isn't
 * enough of a guard either.
 *
 * TestSession accounts are no longer a fixed size -- `init` sizes each one
 * to its actual signer count, question count, name and URI length (see
 * `TestSession::space_for` in programs/decexam/src/state.rs), so a session
 * with 10 questions is a different byte size than one with 50. That rules
 * out the exact `dataSize` filter this used to rely on: two accounts of the
 * *same current layout* can legitimately have different sizes now. The
 * discriminator `memcmp` filter below still scopes the RPC call to
 * TestSession-typed accounts specifically (a cryptographic hash match, not
 * a size heuristic), and `MIN_TEST_SESSION_SIZE` -- the smallest any
 * genuine TestSession could ever be (1 signer, 1 question, empty name and
 * URI) -- cheaply rules out the pathological "garbage-length hang" case
 * client-side, before decode is ever attempted, without needing every
 * account to match one exact size.
 */
// Re-exported from accountDecode.ts, which derives it from the shared
// size formula rather than hardcoding it.
//
// This was a literal `403`, attributed to `TestSession::space_for(1, 1, 0,
// 0)` -- a four-argument call to a five-argument function. The true
// minimum is 358, so the guard was 45 bytes too high and silently dropped
// every small session from this list: three real devnet sessions (393-400
// bytes, all 1-question) never appeared in the student-facing "pick a
// session to join" list at all. A floor that is too high fails silently,
// which is why it is now computed instead of written down.

export async function listTestSessions(): Promise<{ pubkey: PublicKey; account: TestSessionAccount }[]> {
  // One discriminator-filtered scan. An unfiltered scan is not the
  // alternative: it would pull every registration and submission the
  // program has ever held. Callers cache the result for 60s.
  //
  // `decodeSession` is the whole guard: it checks the discriminator,
  // applies the size floor that keeps Borsh from reading a garbage length,
  // and decodes with the camelCase coder. It returns null rather than
  // throwing, so one unreadable account cannot take out the list.
  const filter = sessionMemcmp();
  const resp = await connection.getProgramAccounts(PROGRAM_ID, {
    filters: [{ memcmp: { offset: filter.offset, bytes: filter.bytes as string } }],
  });
  const sessions: { pubkey: PublicKey; account: TestSessionAccount }[] = [];
  for (const { pubkey, account } of resp) {
    const decoded = decodeSession(account.data);
    if (decoded) sessions.push({ pubkey, account: decoded as unknown as TestSessionAccount });
  }
  return sessions.sort((a, b) => b.account.startTime.toNumber() - a.account.startTime.toNumber());
}

/** How a given wallet relates to a test: it created it, it is one of its configured signers, or neither. */
export type SessionRole = "authority" | "signer";

/**
 * The wallet's role on a session, or null if it has none.
 *
 * Shared by Home and the dashboard so the two can never disagree about
 * which tests belong on a creator's list. Both used to check
 * `authority.equals(publicKey)` alone, which meant a wallet added to
 * someone else's test as a signer saw *nothing* -- not in "Your tests",
 * not anywhere -- even though approving that test is the one thing it was
 * added to do. `signers` is already on the fetched account, so including
 * it costs no extra RPC.
 */
export function sessionRoleFor(account: TestSessionAccount, wallet: PublicKey): SessionRole | null {
  if (account.authority.equals(wallet)) return "authority";
  return account.signers.some((s) => s.equals(wallet)) ? "signer" : null;
}

export type RegistrationRef = { sessionPda: PublicKey; rollNumber: number };

/**
 * Every (session, rollNumber) pair for every StudentRegistration on the
 * program, in ONE getProgramAccounts -- the data source behind Home's
 * cross-session creator stats, which would otherwise need a separate
 * getProgramAccounts per test (see fetchSessionRosterStats's own doc
 * comment: that's the most credit-expensive call this app makes, and
 * paying it once per test instead of once ever doesn't scale with a
 * creator's test count).
 *
 * `dataSlice: {offset: 8, length: 36}` returns exactly `test_session`
 * (32 bytes) + `roll_number` (u32 LE, 4 bytes) and nothing else -- not the
 * variable-length `name`, not `cnic_hash`. Both fields sit before the
 * `String` in StudentRegistration's layout (see state.rs), so the offsets
 * are fixed regardless of any individual student's name length; nothing
 * after that boundary is safely sliceable the same way. Two side effects
 * worth having on purpose: no student's name or CNIC hash ever crosses the
 * wire for this call, and there is no length-prefixed field left in the
 * slice at all -- unlike `listTestSessions`, whose whole
 * `MIN_TEST_SESSION_SIZE` guard exists to dodge a garbage-length hang from
 * a mis-decoded Vec/String, that hazard is structurally impossible here.
 */
export async function listAllRegistrationRefs(): Promise<RegistrationRef[]> {
  const coder = readOnlyProgram.coder.accounts;
  const filter = coder.memcmp("studentRegistration");
  const resp = await connection.getProgramAccounts(PROGRAM_ID, {
    filters: [...(filter?.offset !== undefined && filter?.bytes !== undefined ? [{ memcmp: filter }] : [])],
    dataSlice: { offset: 8, length: 36 },
  });

  const refs: RegistrationRef[] = [];
  for (const { account } of resp) {
    // A short slice means the account itself is shorter than offset+length
    // (i.e. not actually a full StudentRegistration despite matching the
    // discriminator filter) -- skip rather than read out-of-bounds bytes.
    if (account.data.length !== 36) continue;
    refs.push({
      sessionPda: new PublicKey(account.data.subarray(0, 32)),
      rollNumber: account.data.readUInt32LE(32),
    });
  }
  return refs;
}

export type DecodedSessionEvent = {
  name: string;
  data: Record<string, unknown>;
  signature: string;
  blockTime: number | null;
};

/**
 * Reconstructs a session's full on-chain history from transaction logs --
 * every `emit!`'d event across every instruction that ever touched it, not
 * just its current snapshot. `getSignaturesForAddress` matches any
 * transaction that *references* the session pubkey, which covers every
 * instruction here since `test_session` appears in each of their
 * `Accounts` structs (as `has_one` or a plain account), even when it's
 * only read, not written. Used by the creator-only audit log (AuditLog.tsx).
 */
/**
 * How many signatures the audit walk will actually open.
 *
 * This used to ask for 1,000 signatures and then `getTransaction` each one
 * **serially** -- up to ~1,001 RPC calls on a single page load, enough on
 * its own to get rate-limited off a free endpoint. The audit view shows
 * newest-first and nobody pages past the recent history, so the walk is
 * bounded and the transactions are fetched in small parallel batches
 * instead of one at a time.
 */
const MAX_AUDIT_SIGNATURES = 100;
const AUDIT_FETCH_CONCURRENCY = 8;

export async function fetchSessionEvents(sessionPda: PublicKey): Promise<DecodedSessionEvent[]> {
  const parser = new anchor.EventParser(PROGRAM_ID, readOnlyProgram.coder);
  const sigs = await connection.getSignaturesForAddress(sessionPda, { limit: MAX_AUDIT_SIGNATURES });

  // Indexed by position so the newest-first order survives the concurrency.
  // Deliberately NOT `runWithConcurrency` -- that helper returns void and
  // fires its workers off unawaited, which would hand back an empty array.
  const perSignature: DecodedSessionEvent[][] = sigs.map(() => []);
  let next = 0;
  const worker = async () => {
    while (next < sigs.length) {
      const i = next++;
      const { signature, blockTime } = sigs[i];
      const tx = await connection
        .getTransaction(signature, { commitment: COMMITMENT, maxSupportedTransactionVersion: 0 })
        .catch(() => null);
      const logs = tx?.meta?.logMessages;
      if (!logs) continue;
      for (const event of parser.parseLogs(logs)) {
        perSignature[i].push({
          name: event.name,
          data: event.data as Record<string, unknown>,
          signature,
          blockTime: blockTime ?? null,
        });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AUDIT_FETCH_CONCURRENCY, sigs.length) }, worker));
  // Signatures come back newest-first; preserve that order for the audit log.
  return perSignature.flat();
}

export async function chainTime(): Promise<number> {
  const slot = await connection.getSlot();
  const blockTime = await connection.getBlockTime(slot);
  if (blockTime === null) throw new Error("cluster returned no block time");
  return blockTime;
}

/**
 * Chain-aware counterpart to errors.ts's `describeError`. The
 * empty-message fallback below is there for the same reason as in that
 * file -- a `crypto.subtle` rejection is a `DOMException` with no
 * message at all, and without this the caller renders a bare "failed
 * to...:" with nothing after it.
 */
/** The program's own error line from a failed transaction's logs, if any. */
function reasonFromLogs(err: unknown): string | null {
  const logs = (err as { logs?: unknown })?.logs;
  if (!Array.isArray(logs)) return null;
  for (const line of logs) {
    const m = typeof line === "string" ? line.match(/Error Message: (.+?)\.?$/) ?? line.match(/failed: (.+)$/) : null;
    if (m) return m[1];
  }
  return null;
}

function reasonFromCause(err: unknown): string | null {
  const cause = (err as { cause?: unknown; error?: unknown })?.cause ?? (err as { error?: unknown })?.error;
  if (cause instanceof Error && cause !== err) return cause.message?.trim() || null;
  const message = (cause as { message?: unknown })?.message;
  return typeof message === "string" && message.trim() ? message.trim() : null;
}

export function describeError(err: unknown): string {
  if (err instanceof anchor.AnchorError) {
    return `${err.error.errorCode.code}: ${err.error.errorMessage}`;
  }
  if (err instanceof Error) {
    // A wallet or send failure often has an empty message, which used to
    // surface as the bare word "Error". The real reason is usually in the
    // transaction logs or a wrapped cause.
    return err.message?.trim() || reasonFromLogs(err) || reasonFromCause(err) || err.name?.trim() || "unknown error";
  }
  if (err === null || err === undefined) return "unknown error";
  try {
    return String(err).trim() || "unknown error";
  } catch {
    // Null-prototype objects have no toString. This runs inside catch
    // blocks, so throwing here would turn a handled failure into an
    // unhandled one.
    return "unknown error";
  }
}

/**
 * The program's own error code (e.g. "AlreadyLocked", "SessionNotUnlocked",
 * "ExamWindowClosed") if `err` is a genuine on-chain rejection, or `null`
 * for anything else -- notably a real network-level failure (a plain
 * Error/TypeError from a dropped connection, never an AnchorError). Used
 * by TakeTest.tsx's offline retry logic to tell "this can never succeed,
 * stop retrying and tell the student" apart from "this just needs the
 * network back, keep the pending marker."
 */
export function anchorErrorCode(err: unknown): string | null {
  return err instanceof anchor.AnchorError ? err.error.errorCode.code : null;
}

/**
 * Thrown by `sendInBatches` when one or more chunks didn't make it, instead
 * of a bare Error -- callers that need to know exactly which of the
 * original `instructions` landed (anything tracking per-item state, like
 * RegisterStudents.tsx assigning roll numbers) can use `failedInstructionIndexes`
 * to retry precisely the right subset instead of either re-sending
 * everything (duplicating what already succeeded on-chain) or giving up.
 * Callers that don't care still work unchanged: this `extends Error`, so
 * `describeError`/a plain `.message` read still behaves the same as any
 * other thrown error.
 */
export class PartialBatchFailureError extends Error {
  readonly succeededCount: number;
  readonly failedInstructionIndexes: number[];
  readonly cause: unknown;
  constructor(message: string, succeededCount: number, failedInstructionIndexes: number[], cause: unknown) {
    super(message);
    this.name = "PartialBatchFailureError";
    this.succeededCount = succeededCount;
    this.failedInstructionIndexes = failedInstructionIndexes;
    this.cause = cause;
  }
}

// A fixed 32-byte value, valid base58, needed only to occupy the
// recentBlockhash field's slot while *measuring* candidate chunk sizes
// below -- never sent anywhere. blockhash is a fixed-size field regardless
// of its actual bytes, so a packing decision made against this placeholder
// is identical to what the real blockhash (fetched separately, per chunk,
// by buildBatchTx right before sending) will produce.
const DUMMY_BLOCKHASH = PublicKey.default.toBase58();

/**
 * Stand-in account used only to *measure* a chunk's serialized size before
 * the real account is known (currently the per-chunk durable nonce).
 *
 * Deliberately NOT `PublicKey.default`: that is the all-zeros key, which is
 * byte-identical to `SystemProgram.programId`. Every one of these
 * transactions already references the System Program, so a zeros
 * placeholder silently *deduplicates* against it in the account-keys table
 * and measures 32 bytes smaller than the real transaction -- which packed
 * chunks that then failed at send time with "Transaction too large:
 * 1240 > 1232". An arbitrary non-zero pattern can't collide with the
 * System Program, the fee payer, or any PDA this app derives.
 */
const SIZING_PLACEHOLDER_PUBKEY = new PublicKey(new Uint8Array(32).fill(7));

/**
 * Splits `instructions` into chunks guaranteed to fit in one transaction,
 * by measuring each candidate chunk's real serialized size instead of
 * assuming a fixed instruction count is safe.
 *
 * A fixed count is not safe in general: transaction size depends on how
 * many *unique* accounts a chunk's instructions touch, not how many
 * instructions there are. `register_student` creates three brand-new
 * accounts (registration, cnic_marker, candidate) on every call, so its
 * account-keys table grows fast -- ten calls with realistic student names
 * measured at ~1,950 bytes in production, well past the 1,232-byte
 * ceiling ("Transaction too large: 1953 > 1232"), while ten calls to an
 * instruction that mostly reuses the same handful of accounts (most of
 * this app's other batched instructions) fits comfortably. There is no
 * single instruction count that is safe across every instruction shape
 * this app builds, so this measures instead of assuming -- `maxPerChunk`
 * (the caller's `batchSize`) still applies as an upper bound, so callers
 * whose instructions safely fit `batchSize` at a time see no change in
 * chunking at all; only a chunk that would actually overflow gets split
 * smaller.
 */
/**
 * Packs `atoms` -- each an indivisible group of one or more instructions
 * that must always land in the same transaction together (a lone
 * instruction for the common case, or e.g. a nonce account's
 * [createAccountWithSeed, nonceInitialize] pair, which would silently
 * break if split across two transactions that can land in either order) --
 * into chunks guaranteed to fit in one transaction, by measuring each
 * candidate chunk's real serialized size instead of assuming a fixed count
 * is safe.
 *
 * A fixed count is not safe in general: transaction size depends on how
 * many *unique* accounts a chunk's instructions touch, not how many
 * instructions there are. `register_student` creates three brand-new
 * accounts (registration, cnic_marker, candidate) on every call, so its
 * account-keys table grows fast -- ten calls with realistic student names
 * measured at ~1,950 bytes in production, well past the 1,232-byte
 * ceiling ("Transaction too large: 1953 > 1232"), while ten calls to an
 * instruction that mostly reuses the same handful of accounts (most of
 * this app's other batched instructions) fits comfortably. There is no
 * single instruction count that is safe across every instruction shape
 * this app builds, so this measures instead of assuming -- `maxPerChunk`
 * (the caller's `batchSize`) still applies as an upper bound, so callers
 * whose instructions safely fit `batchSize` at a time see no change in
 * chunking at all; only a chunk that would actually overflow gets split
 * smaller.
 *
 * `reserveInstructions` lets a caller reserve room for something that gets
 * prepended to every real chunk later but isn't part of `atoms` itself --
 * `sendInBatchesDurable` uses this for the per-chunk AdvanceNonceAccount
 * instruction every durable-nonce transaction needs as its first
 * instruction: its byte cost is identical no matter which real nonce
 * account ends up there (a fixed-size pubkey slot either way), so a
 * placeholder pubkey here measures it accurately without needing to know
 * the real nonce accounts yet.
 */
function packAtomsIntoChunks(
  atoms: TransactionInstruction[][],
  feePayer: PublicKey,
  maxAtomsPerChunk: number,
  reserveInstructions: TransactionInstruction[] = []
): TransactionInstruction[][] {
  const fits = (ixs: TransactionInstruction[]): boolean => {
    const tx = new Transaction();
    tx.add(...reserveInstructions, ...ixs);
    tx.feePayer = feePayer;
    tx.recentBlockhash = DUMMY_BLOCKHASH;
    try {
      // requireAllSignatures/verifySignatures: false -- these are unsigned
      // candidate transactions, being measured for size, not sent.
      tx.serialize({ requireAllSignatures: false, verifySignatures: false });
      return true;
    } catch {
      return false;
    }
  };

  const chunks: TransactionInstruction[][] = [];
  let current: TransactionInstruction[] = [];
  let currentAtomCount = 0;
  for (const atom of atoms) {
    const candidate = [...current, ...atom];
    if (currentAtomCount + 1 <= maxAtomsPerChunk && fits(candidate)) {
      current = candidate;
      currentAtomCount++;
      continue;
    }
    if (current.length > 0) chunks.push(current);
    // A single atom that doesn't fit on its own is a real, unrecoverable
    // problem -- e.g. a student name near MAX_STUDENT_NAME_LEN pushing
    // even a lone registerStudent call over the ceiling. Surface it
    // clearly here rather than silently starting a new chunk with it and
    // having that same atom fail later, deep inside a batch, with a far
    // less specific error.
    if (!fits(atom)) {
      const bytes = atom.reduce((n, ix) => n + ix.data.length, 0);
      const accounts = atom.reduce((n, ix) => n + ix.keys.length, 0);
      throw new Error(`a single unit (${bytes} bytes of data, ${accounts} accounts) is too large to fit in any transaction on its own`);
    }
    current = [...atom];
    currentAtomCount = 1;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function packIntoChunks(
  instructions: TransactionInstruction[],
  feePayer: PublicKey,
  maxPerChunk: number,
  reserveInstructions: TransactionInstruction[] = []
): TransactionInstruction[][] {
  return packAtomsIntoChunks(
    instructions.map((ix) => [ix]),
    feePayer,
    maxPerChunk,
    reserveInstructions
  );
}

/**
 * Priority fees. Every transaction this app sent used to go out at the bare
 * 5000-lamport base fee with no priority bid at all, which on a busy cluster
 * is indistinguishable from asking to be dropped -- and a dropped
 * transaction surfaces identically to an expired one, which is what made
 * the original bug so hard to see.
 *
 * The price is *signed into* every transaction, so it can never be raised
 * mid-batch without asking the wallet to sign again (the one thing this
 * whole design exists to avoid). There is exactly one bid per batch, so bid
 * high: at 100,000 microLamports/CU and a ~250,000 CU chunk the priority
 * fee is ~25,000 lamports (0.000025 SOL) per transaction -- about 0.00095
 * SOL across a 150-student batch, against ~2.3 SOL of student funding and
 * rent for those same students. It is 0.04% of the cost and buys the
 * difference between landing and not.
 */
export const PRIORITY_FLOOR_CREATOR = 100_000;
/** Student actions are paid out of the 0.0125 SOL their exam wallet was funded with, so they bid lower. */
export const PRIORITY_FLOOR_STUDENT = 10_000;
const PRIORITY_CEILING = 1_000_000;

/** Conservative fallbacks when no preflight measurement was supplied. */
const DEFAULT_UNITS_PER_ITEM = 50_000;
const DEFAULT_UNITS_OVERHEAD = 30_000;
const MAX_COMPUTE_UNITS = 1_400_000;

/**
 * A floor, nudged *upward* by what the cluster is actually paying -- never
 * downward. Deriving the price purely from `getRecentPrioritizationFees`
 * would reproduce the original no-priority behaviour on a quiet devnet,
 * where that call returns mostly zeros.
 */
async function resolvePriorityPrice(floor: number): Promise<number> {
  try {
    const recent = await connection.getRecentPrioritizationFees();
    const nonZero = recent.map((f) => f.prioritizationFee).filter((f) => f > 0).sort((a, b) => a - b);
    const p75 = nonZero.length > 0 ? nonZero[Math.floor(nonZero.length * 0.75)] : 0;
    return Math.min(PRIORITY_CEILING, Math.max(floor, p75 * 2));
  } catch {
    // A pricing hint must never be able to fail the batch.
    return floor;
  }
}

function computeUnitLimitFor(itemCount: number, unitsPerItem: number, overhead: number): number {
  return Math.min(MAX_COMPUTE_UNITS, Math.ceil((overhead + itemCount * unitsPerItem) * 1.25));
}

/**
 * The two ComputeBudget instructions, at fixed byte width regardless of
 * their values -- which is what lets `packIntoChunks` measure their cost
 * with placeholder values before the real ones are known.
 *
 * ORDER MATTERS on the durable-nonce path: `AdvanceNonceAccount` must be
 * instruction index 0, and ComputeBudget instructions must therefore come
 * *after* it. Verified against a local validator (a ComputeBudget
 * instruction placed before the nonce advance is rejected outright).
 */
function priorityInstructions(units: number, microLamports: number): TransactionInstruction[] {
  return [
    ComputeBudgetProgram.setComputeUnitLimit({ units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports }),
  ];
}

// ---------------------------------------------------------------------------
// The send/confirm driver
// ---------------------------------------------------------------------------

export type ChunkStatus = "landed" | "failed" | "unknown";

export type ChunkOutcome = {
  status: ChunkStatus;
  signature: string | null;
  error?: Error;
};

export type BatchPhase = "preparing" | "signing" | "sending" | "confirming" | "done";

export type BatchProgress = {
  phase: BatchPhase;
  totalChunks: number;
  sent: number;
  landed: number;
  failed: number;
  totalItems: number;
  landedItems: number;
};

type Expiry =
  | { kind: "blockhash"; lastValidBlockHeight: number }
  | { kind: "durable"; noncePubkeys: PublicKey[]; signedNonceValues: string[] };

/** One driver tick: at most one batched status call, regardless of batch size. */
const TICK_MS = 2_000;
/** Cap on sends per tick (~6/s), leaving headroom under a free-tier RPC budget. */
const SENDS_PER_TICK = 12;
/** RPC-side rebroadcast -- costs us no requests of our own. */
const RPC_SIDE_MAX_RETRIES = 5;
const EXPIRY_CHECK_MS = 10_000;

/**
 * How long to wait before re-broadcasting a transaction we've already sent.
 * A transaction not in a block within a couple of slots was probably dropped
 * by the leader; resending sooner than this just burns rate limit.
 */
function rebroadcastDelay(sendCount: number): number {
  if (sendCount < 8) return 4_000;
  if (sendCount < 16) return 8_000;
  return 15_000;
}

/**
 * Drives already-signed transactions to confirmation. It takes signed
 * transactions rather than a wallet, so it *structurally cannot* ask for
 * another signature -- which is the whole one-approval guarantee, enforced
 * by the type signature instead of by a comment.
 *
 * Three things here replace the previous per-chunk `confirmTransaction` /
 * `getSignatureStatus` loops:
 *
 *  1. **One batched status call per tick.** `getSignatureStatuses` takes up
 *     to 256 signatures at once, so confirming 38 chunks costs 1 RPC call
 *     every 2s, not 38. (The old code made ~2,700 calls for a 150-student
 *     batch; this makes ~90.)
 *  2. **Real rebroadcast.** The same signed bytes are re-sent on a backoff
 *     until they land. Identical bytes produce an identical signature, so a
 *     resend is idempotent -- and if the transaction had already landed, the
 *     status poll resolves it on the next tick anyway.
 *  3. **A real expiry oracle.** For a plain blockhash, `getBlockHeight` vs
 *     `lastValidBlockHeight` is the *only* correct signal that a transaction
 *     can no longer land; the old code substituted an arbitrary 75s wall
 *     clock, which was wrong in both directions. For durable nonces, a
 *     consumed nonce means the transaction was processed.
 *
 * A chunk that can't be resolved becomes `unknown`, never `failed` --
 * "we stopped waiting" and "it definitively did not happen" are different
 * facts, and conflating them is what previously drove already-registered
 * students into a duplicate-registration retry.
 */
async function sendSignedBatch(
  signed: Transaction[],
  chunkItemCounts: number[],
  expiry: Expiry,
  opts: {
    onSignature?: (signature: string, chunkIndex: number) => void;
    onProgress?: (progress: BatchProgress) => void;
  } = {}
): Promise<ChunkOutcome[]> {
  if (signed.length === 0) return [];

  type Rec = {
    bytes: Uint8Array;
    signature: string | null;
    status: "pending" | "inflight" | ChunkStatus;
    error?: Error;
    lastSentAt: number;
    sendCount: number;
  };
  // Serialized once: identical bytes every resend, hence an identical
  // signature, hence an idempotent rebroadcast.
  const recs: Rec[] = signed.map((tx) => ({
    bytes: tx.serialize(),
    signature: null,
    status: "pending",
    lastSentAt: 0,
    sendCount: 0,
  }));

  const totalItems = chunkItemCounts.reduce((n, c) => n + c, 0);
  const emit = (phase: BatchPhase) => {
    if (!opts.onProgress) return;
    let landed = 0;
    let failed = 0;
    let sent = 0;
    let landedItems = 0;
    recs.forEach((r, i) => {
      if (r.sendCount > 0) sent++;
      if (r.status === "landed") {
        landed++;
        landedItems += chunkItemCounts[i];
      } else if (r.status === "failed" || r.status === "unknown") {
        failed++;
      }
    });
    opts.onProgress({ phase, totalChunks: recs.length, sent, landed, failed, totalItems, landedItems });
  };

  const outstanding = () => recs.filter((r) => r.status === "pending" || r.status === "inflight");

  // Scale the deadline with batch size, but keep hard floor/ceiling.
  const deadline = Date.now() + Math.min(900_000, Math.max(120_000, 120_000 + recs.length * 2_000));
  let lastExpiryCheck = Date.now();

  emit("sending");

  while (outstanding().length > 0 && Date.now() < deadline) {
    // --- 1. send pass (token-bucketed) ---
    let budget = SENDS_PER_TICK;
    for (let i = 0; i < recs.length && budget > 0; i++) {
      const r = recs[i];
      if (r.status !== "pending" && r.status !== "inflight") continue;
      const due = r.sendCount === 0 || Date.now() - r.lastSentAt >= rebroadcastDelay(r.sendCount);
      if (!due) continue;
      budget--;
      r.lastSentAt = Date.now();
      r.sendCount++;
      try {
        const signature = await connection.sendRawTransaction(r.bytes, {
          // Preflight already ran once against a representative chunk before
          // signing; per-chunk preflight here would add a simulate call per
          // transaction into the same rate limit, and reintroduce the
          // lagging-node false rejections documented above.
          skipPreflight: true,
          maxRetries: RPC_SIDE_MAX_RETRIES,
        });
        const isFirst = r.signature === null;
        r.signature = signature;
        r.status = "inflight";
        if (isFirst) opts.onSignature?.(signature, i);
      } catch (err) {
        // Keep it outstanding and try again next tick -- a send that throws
        // (429, transient network) says nothing about whether an earlier
        // send of the same bytes already landed.
        r.error = err instanceof Error ? err : new Error(String(err));
      }
    }

    // --- 2. poll pass: ONE batched status call for the whole batch ---
    const polled = recs.filter((r) => r.status === "inflight" && r.signature !== null);
    if (polled.length > 0) {
      try {
        const statuses = await getStatusesChunked(polled.map((r) => r.signature as string), false);
        statuses.forEach((status, k) => {
          const r = polled[k];
          if (!status) return;
          if (status.err) {
            r.status = "failed";
            r.error = new Error(`transaction failed on-chain: ${JSON.stringify(status.err)}`);
            return;
          }
          if (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized") {
            r.status = "landed";
          }
        });
      } catch {
        // A failed status poll is not evidence about any transaction; retry next tick.
      }
    }

    // --- 3. expiry pass ---
    if (Date.now() - lastExpiryCheck >= EXPIRY_CHECK_MS) {
      lastExpiryCheck = Date.now();
      try {
        if (expiry.kind === "blockhash") {
          const height = await connection.getBlockHeight(COMMITMENT);
          if (height > expiry.lastValidBlockHeight) {
            for (const r of outstanding()) {
              r.status = "failed";
              r.error = new Error(
                `blockhash expired (block height ${height} > ${expiry.lastValidBlockHeight}) before this transaction landed`
              );
            }
          }
        } else {
          // A durable-nonce transaction never expires on a timer. But the
          // nonce advances the moment the transaction is *processed* (that's
          // what stops a replay), so a changed nonce value means ours was
          // processed even if the status cache has since forgotten it --
          // ask the chain directly for those, searching history.
          const still = outstanding();
          if (still.length > 0) {
            const idx = still.map((r) => recs.indexOf(r));
            const infos = await getAccountsInfoChunked(idx.map((i) => expiry.noncePubkeys[i]));
            const consumed = idx.filter((i, k) => {
              const info = infos[k];
              if (!info) return false;
              return NonceAccount.fromAccountData(info.data).nonce !== expiry.signedNonceValues[i];
            });
            const resolvable = consumed.filter((i) => recs[i].signature !== null);
            if (resolvable.length > 0) {
              const statuses = await getStatusesChunked(resolvable.map((i) => recs[i].signature as string), true);
              statuses.forEach((status, k) => {
                const r = recs[resolvable[k]];
                if (!status) return;
                if (status.err) {
                  r.status = "failed";
                  r.error = new Error(`transaction failed on-chain: ${JSON.stringify(status.err)}`);
                } else {
                  r.status = "landed";
                }
              });
            }
          }
        }
      } catch {
        // Expiry is a backstop, not load-bearing -- try again next window.
      }
    }

    emit("confirming");
    if (outstanding().length === 0) break;
    await new Promise((resolve) => setTimeout(resolve, TICK_MS));
  }

  // Final sweep, searching transaction history. `getSignatureStatuses`
  // without this only sees roughly the last 150 slots (~60s), so a batch
  // that ran for minutes literally cannot observe that its *early* chunks
  // landed -- that false negative is what produced "registered 70 of 150"
  // for transactions that had actually succeeded.
  const stillOut = outstanding().filter((r) => r.signature !== null);
  if (stillOut.length > 0) {
    try {
      const statuses = await getStatusesChunked(stillOut.map((r) => r.signature as string), true);
      statuses.forEach((status, k) => {
        const r = stillOut[k];
        if (!status) return;
        if (status.err) {
          r.status = "failed";
          r.error = new Error(`transaction failed on-chain: ${JSON.stringify(status.err)}`);
        } else if (status.confirmationStatus) {
          r.status = "landed";
        }
      });
    } catch {
      // Fall through to `unknown` below.
    }
  }

  for (const r of recs) {
    if (r.status === "pending" || r.status === "inflight") {
      if (r.signature === null) {
        r.status = "failed";
        r.error ??= new Error("transaction could not be submitted to the network");
      } else {
        r.status = "unknown";
        r.error = new Error("still unconfirmed after the batch deadline -- it may yet land");
      }
    }
  }

  emit("done");
  return recs.map((r) => ({ status: r.status as ChunkStatus, signature: r.signature, error: r.error }));
}

function cumulativeChunkStarts(chunks: TransactionInstruction[][]): number[] {
  const starts: number[] = [];
  let n = 0;
  for (const chunk of chunks) {
    starts.push(n);
    n += chunk.length;
  }
  return starts;
}

// Deterministic (seed-derived, no Keypair to generate or store) durable
// nonce account addresses, owned by the System Program and authorized to
// whichever wallet derives them -- any code that knows a wallet's pubkey
// can re-derive the exact same pool of addresses without persisting
// anything. "decexam-nonce-" avoids colliding with a seed some other app
// might use against the same wallet.
const NONCE_SEED_PREFIX = "decexam-nonce-";
// Provisioned in blocks so a wallet doesn't need a fresh setup approval
// every time a batch is slightly bigger than the last one.
const NONCE_POOL_BLOCK = 32;

/**
 * Above this many chunks, sign against durable nonces instead of a plain
 * blockhash. Below it, a plain blockhash is strictly better: no setup
 * approval, no rent, and one *more* student per transaction (the nonce
 * advance instruction costs 74 bytes of the 1232-byte budget, which at
 * typical name lengths is exactly the difference between 5 and 4).
 *
 * 8 chunks is roughly 40 students -- small enough that even a wallet which
 * renders `signAllTransactions` as N separate taps finishes well inside a
 * blockhash's ~60-90s validity window.
 */
const DURABLE_NONCE_CHUNK_THRESHOLD = 8;

function noncePubkeyForIndex(owner: PublicKey, index: number): Promise<PublicKey> {
  return PublicKey.createWithSeed(owner, NONCE_SEED_PREFIX + index, SystemProgram.programId);
}

/**
 * Wraps a wallet so a second signing request throws in development. The
 * one-approval-per-click rule is the entire point of this module and was
 * previously only a comment -- three separate regressions in this file
 * re-introduced a hidden second `signTransaction`/`signAllTransactions`
 * call, each surfacing to the user as a surprise extra wallet popup. This
 * turns that class of bug into an immediate, loud failure in dev.
 *
 * Deliberately scoped per *signing phase*, not per click: a cold wallet
 * legitimately signs twice on its very first large batch (once to create
 * its nonce pool, once for the registration itself), and those are two
 * separate, individually-explained approvals.
 */
function oneShotWallet(wallet: SigningWallet): SigningWallet {
  let used = false;
  const guard = () => {
    if (used && import.meta.env.DEV) {
      throw new Error(
        "BUG: this batch asked the wallet to sign twice -- see the one-approval invariant in sendBatch/sendSignedBatch"
      );
    }
    used = true;
  };
  return {
    publicKey: wallet.publicKey,
    async signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T> {
      guard();
      return wallet.signTransaction(tx);
    },
    async signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]> {
      guard();
      return wallet.signAllTransactions(txs);
    },
  };
}

function buildTx(instructions: TransactionInstruction[], feePayer: PublicKey, recentBlockhash: string): Transaction {
  const tx = new Transaction();
  tx.add(...instructions);
  tx.feePayer = feePayer;
  tx.recentBlockhash = recentBlockhash;
  return tx;
}

/**
 * Ensures at least `minCount` durable nonce accounts exist, funded and
 * authorized by `wallet.publicKey`. Accounts that already exist are left
 * untouched -- a durable nonce re-arms itself the moment a transaction
 * using it lands, so the same pool is reused forever by every future batch
 * this wallet sends.
 *
 * The rent locked here is fully refundable via a nonce withdraw: the SOL is
 * parked, not spent, unlike a transaction fee.
 *
 * **This asks the wallet to sign exactly once, and never retries.** The
 * previous version wrapped its send in a `maxSetupAttempts` loop that
 * called `signAllTransactions` again on every round -- which is precisely
 * where the repeated wallet popups came from. Now, if setup can't complete,
 * it throws *before* the registration signature is ever requested: nothing
 * was spent, and the user's next click is a fresh deliberate approval
 * rather than a surprise second prompt.
 */
async function ensureNoncePool(
  wallet: SigningWallet,
  minCount: number,
  onProgress?: (progress: BatchProgress) => void
): Promise<PublicKey[]> {
  const targetCount = Math.max(minCount, NONCE_POOL_BLOCK * Math.ceil(minCount / NONCE_POOL_BLOCK));
  const pubkeys = await Promise.all(
    Array.from({ length: targetCount }, (_, i) => noncePubkeyForIndex(wallet.publicKey, i))
  );

  const infos = await getAccountsInfoChunked(pubkeys);
  const missing = infos.map((info, i) => (info === null ? i : -1)).filter((i) => i >= 0);
  if (missing.length === 0) return pubkeys.slice(0, minCount);

  const rentExempt = await connection.getMinimumBalanceForRentExemption(NONCE_ACCOUNT_LENGTH);
  const needed = rentExempt * missing.length;
  const balance = await connection.getBalance(wallet.publicKey);
  if (balance < needed) {
    throw new Error(
      `wallet needs ~${(needed / LAMPORTS_PER_SOL).toFixed(4)} SOL to set up ${missing.length} reusable nonce account(s) ` +
        `(one-time, refundable rent), but only has ~${(balance / LAMPORTS_PER_SOL).toFixed(4)} SOL. ` +
        `Fund the wallet and try again -- nothing was registered.`
    );
  }

  // create+init must land in the same transaction and in that order --
  // initializing an account that doesn't exist yet fails, and two separate
  // transactions can otherwise land in either order. packAtomsIntoChunks
  // keeps each pair together no matter how chunking splits.
  const pairs = missing.map((i) => [
    SystemProgram.createAccountWithSeed({
      fromPubkey: wallet.publicKey,
      newAccountPubkey: pubkeys[i],
      basePubkey: wallet.publicKey,
      seed: NONCE_SEED_PREFIX + i,
      lamports: rentExempt,
      space: NONCE_ACCOUNT_LENGTH,
      programId: SystemProgram.programId,
    }),
    SystemProgram.nonceInitialize({ noncePubkey: pubkeys[i], authorizedPubkey: wallet.publicKey }),
  ]);

  const price = await resolvePriorityPrice(PRIORITY_FLOOR_CREATOR);
  const reserve = priorityInstructions(MAX_COMPUTE_UNITS, price);
  const chunks = packAtomsIntoChunks(pairs, wallet.publicKey, 20, reserve);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();

  const signer = oneShotWallet(wallet);
  const built = chunks.map((chunk) =>
    buildTx(
      [...priorityInstructions(computeUnitLimitFor(chunk.length / 2, 15_000, 20_000), price), ...chunk],
      wallet.publicKey,
      blockhash
    )
  );
  const signed = await signer.signAllTransactions(built);

  const outcomes = await sendSignedBatch(
    signed,
    chunks.map((c) => c.length / 2),
    { kind: "blockhash", lastValidBlockHeight },
    { onProgress }
  );

  const bad = outcomes.filter((o) => o.status !== "landed");
  if (bad.length > 0) {
    const created = outcomes.filter((o) => o.status === "landed").reduce((n, _, i) => n + chunks[i].length / 2, 0);
    throw new Error(
      `could not finish setting up the reusable nonce accounts this batch size needs ` +
        `(${created} of ${missing.length} created): ${describeError(bad[0].error)}. ` +
        `Nothing was registered -- click Register again to retry.`
    );
  }
  return pubkeys.slice(0, minCount);
}

export type BatchSendResult = {
  chunkOutcomes: ChunkOutcome[];
  /** Per original instruction, parallel to the `instructions` argument. */
  itemStatus: ChunkStatus[];
  signatureForItem: (string | null)[];
  signatures: string[];
  usedDurableNonces: boolean;
  chunkCount: number;
};

/**
 * Throws, with the real reason, unless every instruction in a `sendBatch`
 * result landed. `sendBatch` deliberately reports failures instead of
 * throwing, so a caller that just awaits it would carry on as if a refused
 * transaction had succeeded.
 */
export function assertBatchLanded(result: BatchSendResult, what: string): void {
  if (result.itemStatus.every((s) => s === "landed")) return;
  const failed = result.chunkOutcomes.find((o) => o.error !== undefined && o.error !== null);
  throw new Error(`${what} did not go through: ${failed ? describeError(failed.error) : "the network did not confirm it"}`);
}

/**
 * The single entry point for sending many instructions under ONE wallet
 * approval. Returns per-instruction outcomes rather than throwing on
 * partial completion, so callers that track per-item state (which students
 * actually registered) can reconcile precisely.
 */
export async function sendBatch(
  wallet: SigningWallet,
  instructions: TransactionInstruction[],
  opts: {
    batchSize?: number;
    /** microLamports/CU floor; `null` disables priority fees entirely. */
    priorityFloor?: number | null;
    /** Measured by a preflight simulation where available (see simulateChunk). */
    unitsPerItem?: number;
    forceDurable?: boolean;
    onSignature?: (signature: string) => void;
    onProgress?: (progress: BatchProgress) => void;
  } = {}
): Promise<BatchSendResult> {
  const batchSize = opts.batchSize ?? 10;
  const unitsPerItem = opts.unitsPerItem ?? DEFAULT_UNITS_PER_ITEM;
  const price = opts.priorityFloor === null ? 0 : await resolvePriorityPrice(opts.priorityFloor ?? PRIORITY_FLOOR_CREATOR);
  const usePriority = price > 0;

  // Sizing placeholders: ComputeBudget and nonce-advance instructions are
  // fixed-width regardless of their values, so measuring with placeholders
  // is exact (the same trick DUMMY_BLOCKHASH uses).
  const priorityReserve = usePriority ? priorityInstructions(MAX_COMPUTE_UNITS, price) : [];
  const nonceReserve = SystemProgram.nonceAdvance({
    noncePubkey: SIZING_PLACEHOLDER_PUBKEY,
    authorizedPubkey: wallet.publicKey,
  });

  // Pack once for the plain shape to decide which path to take, then re-pack
  // once if durable (the reserve set differs, so chunk boundaries do too).
  // Decide from the plain packing and never loop, so the decision can't oscillate.
  const plainChunks = packIntoChunks(instructions, wallet.publicKey, batchSize, priorityReserve);
  const usedDurableNonces = opts.forceDurable ?? plainChunks.length > DURABLE_NONCE_CHUNK_THRESHOLD;
  const chunks = usedDurableNonces
    ? packIntoChunks(instructions, wallet.publicKey, batchSize, [nonceReserve, ...priorityReserve])
    : plainChunks;
  const chunkStartIndex = cumulativeChunkStarts(chunks);

  let expiry: Expiry;
  let built: Transaction[];

  if (usedDurableNonces) {
    const noncePubkeys = await ensureNoncePool(wallet, chunks.length, opts.onProgress);
    const infos = await getAccountsInfoChunked(noncePubkeys);
    const nonceValues = infos.map((info, i) => {
      if (!info) throw new Error(`nonce account ${noncePubkeys[i].toBase58()} unexpectedly missing after provisioning`);
      return NonceAccount.fromAccountData(info.data).nonce;
    });
    built = chunks.map((chunk, i) =>
      buildTx(
        [
          // AdvanceNonceAccount MUST be instruction index 0; ComputeBudget
          // follows it (verified against a validator -- the reverse order is
          // rejected outright).
          SystemProgram.nonceAdvance({ noncePubkey: noncePubkeys[i], authorizedPubkey: wallet.publicKey }),
          ...(usePriority ? priorityInstructions(computeUnitLimitFor(chunk.length, unitsPerItem, DEFAULT_UNITS_OVERHEAD), price) : []),
          ...chunk,
        ],
        wallet.publicKey,
        nonceValues[i]
      )
    );
    expiry = { kind: "durable", noncePubkeys, signedNonceValues: nonceValues };
  } else {
    // One blockhash for the whole batch, not one per chunk: the old code
    // fired N simultaneous getLatestBlockhash calls and then had no usable
    // lastValidBlockHeight to judge expiry against.
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
    built = chunks.map((chunk) =>
      buildTx(
        [
          ...(usePriority ? priorityInstructions(computeUnitLimitFor(chunk.length, unitsPerItem, DEFAULT_UNITS_OVERHEAD), price) : []),
          ...chunk,
        ],
        wallet.publicKey,
        blockhash
      )
    );
    expiry = { kind: "blockhash", lastValidBlockHeight };
  }

  opts.onProgress?.({
    phase: "signing",
    totalChunks: chunks.length,
    sent: 0,
    landed: 0,
    failed: 0,
    totalItems: instructions.length,
    landedItems: 0,
  });

  // THE one signing call. Everything after this point is send/confirm only.
  const signer = oneShotWallet(wallet);
  const signed = await signer.signAllTransactions(built);

  const chunkOutcomes = await sendSignedBatch(
    signed,
    chunks.map((c) => c.length),
    expiry,
    { onSignature: opts.onSignature ? (sig) => opts.onSignature?.(sig) : undefined, onProgress: opts.onProgress }
  );

  const itemStatus: ChunkStatus[] = new Array(instructions.length).fill("failed");
  const signatureForItem: (string | null)[] = new Array(instructions.length).fill(null);
  chunkOutcomes.forEach((outcome, i) => {
    for (let j = 0; j < chunks[i].length; j++) {
      itemStatus[chunkStartIndex[i] + j] = outcome.status;
      signatureForItem[chunkStartIndex[i] + j] = outcome.signature;
    }
  });

  return {
    chunkOutcomes,
    itemStatus,
    signatureForItem,
    signatures: chunkOutcomes.map((o) => o.signature).filter((s): s is string => s !== null),
    usedDurableNonces,
    chunkCount: chunks.length,
  };
}

/**
 * Simulates one representative chunk *before* anything is signed, so a
 * doomed batch (underfunded payer, closed registration, malformed
 * instruction) fails in seconds with the real on-chain reason instead of
 * after minutes of transactions that silently never confirm.
 *
 * Returns the measured compute units so the caller can size an accurate
 * ComputeUnitLimit rather than paying priority fees against the ~1.2M
 * default.
 *
 * Honest limitation: this proves the instruction *shape* is valid, not that
 * the last chunk will succeed -- the fee payer's balance drains as the batch
 * runs, so an affordability check has to be made separately and up front.
 */
export async function simulateChunk(
  instructions: TransactionInstruction[],
  feePayer: PublicKey
): Promise<{ unitsConsumed: number }> {
  const tx = new Transaction();
  tx.add(...instructions);
  tx.feePayer = feePayer;
  // No signers argument: for a legacy Transaction, simulateTransaction
  // refetches a fresh blockhash and skips signature verification itself.
  const sim = await connection.simulateTransaction(tx);
  if (sim.value.err) {
    const logs = sim.value.logs?.slice(-3).join(" | ");
    throw new Error(`${JSON.stringify(sim.value.err)}${logs ? ` -- ${logs}` : ""}`);
  }
  return { unitsConsumed: sim.value.unitsConsumed ?? 0 };
}

function throwIfIncomplete(result: BatchSendResult, totalInstructions: number): void {
  const failedIndexes = result.itemStatus
    .map((status, i) => (status === "landed" ? -1 : i))
    .filter((i) => i >= 0);
  if (failedIndexes.length === 0) return;
  const succeededCount = totalInstructions - failedIndexes.length;
  const firstError = result.chunkOutcomes.find((o) => o.status !== "landed" && o.error)?.error;
  throw new PartialBatchFailureError(
    `${succeededCount} of ${totalInstructions} sent successfully; ${describeError(firstError)}`,
    succeededCount,
    failedIndexes,
    firstError
  );
}

/**
 * Legacy all-or-nothing wrapper around `sendBatch`, kept so existing callers
 * (SessionDashboard, TakeTest) need no changes. Prefer `sendBatch` directly
 * for anything that tracks per-item state: this collapses the `unknown`
 * outcome into a failure, which those callers can't act on any better.
 */
export async function sendInBatches(
  wallet: SigningWallet,
  instructions: TransactionInstruction[],
  batchSize = 10,
  onSignature?: (signature: string) => void,
  priorityFloor: number | null = PRIORITY_FLOOR_CREATOR
): Promise<number> {
  const result = await sendBatch(wallet, instructions, { batchSize, onSignature, priorityFloor });
  throwIfIncomplete(result, instructions.length);
  return result.chunkCount;
}

/**
 * Kept as a distinct name for callers that want to force durable nonces
 * regardless of batch size. `sendBatch` already chooses automatically, so
 * new code should just call that.
 */
export async function sendInBatchesDurable(
  wallet: SigningWallet,
  instructions: TransactionInstruction[],
  batchSize = 10,
  onSignature?: (signature: string) => void
): Promise<number> {
  const result = await sendBatch(wallet, instructions, { batchSize, onSignature, forceDurable: true });
  throwIfIncomplete(result, instructions.length);
  return result.chunkCount;
}

/**
 * Solana Explorer link for a transaction signature.
 *
 * The cluster query comes from rpcConfig, so this follows whatever
 * `VITE_SOLANA_RPC_URL` points at instead of assuming devnet for every
 * deployed build the way it used to -- a mainnet deployment would
 * otherwise have linked every transaction to a devnet explorer page that
 * shows "not found".
 */
export function explorerUrl(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}${explorerClusterQuery()}`;
}

/** The cluster this build is talking to, for anything that needs to say so out loud. */
export const SOLANA_CLUSTER = CLUSTER;

export function statusLabel(status: unknown): string {
  if (status && typeof status === "object") {
    const key = Object.keys(status as object)[0];
    if (key) return key;
  }
  return String(status);
}
