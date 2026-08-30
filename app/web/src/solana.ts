import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionExpiredBlockheightExceededError,
  type Signer,
  type TransactionInstruction,
  type VersionedTransaction,
} from "@solana/web3.js";
import type { Decexam } from "./idl/decexam";
import idl from "./idl/decexam.json";
import type { TestSessionAccount } from "./hooks";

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

// Defaults to the local surfpool instance -- no cloudflared tunnel in the
// loop, so nothing to keep alive or go stale, for local dev with zero
// config. Set VITE_RPC_ENDPOINT/VITE_WS_ENDPOINT (e.g. as Vercel project
// environment variables, never committed) to point a deployed build at a
// remote cluster instead. "127.0.0.1" also happens to satisfy
// wallet-standard's getChainForEndpoint() regex, correctly declaring
// "localnet" to a connecting wallet instead of silently defaulting to
// "mainnet" -- a remote RPC hostname containing "devnet" gets the same
// benefit for that cluster.
export const RPC_ENDPOINT = import.meta.env.VITE_RPC_ENDPOINT ?? "http://127.0.0.1:8899";

// surfpool (and most remote providers) serve their pub/sub WebSocket (used
// by connection.confirmTransaction to learn when a signature lands) on a
// *separate* endpoint from the JSON-RPC HTTP one -- Connection can't infer
// that on its own, so without this it silently never learns of
// confirmation and always times out at 30s even when the transaction
// actually landed.
const WS_ENDPOINT = import.meta.env.VITE_WS_ENDPOINT ?? "ws://127.0.0.1:8900";

// web3.js's default confirmTransactionInitialTimeout is 30s -- too tight for
// a devnet RPC under load, where a transaction can land well after that but
// this Connection gives up and reports "not confirmed" anyway even though
// it actually succeeded (the confusing case this bumps the ceiling for).
export const connection = new Connection(RPC_ENDPOINT, {
  commitment: "confirmed",
  wsEndpoint: WS_ENDPOINT,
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
  new anchor.AnchorProvider(connection, unsignableWallet, { commitment: "confirmed" })
);

function isBlockhashExpiredError(err: unknown): boolean {
  if (err instanceof TransactionExpiredBlockheightExceededError) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /blockhash not found/i.test(message) || /block height exceeded/i.test(message);
}

/**
 * Two independent reasons a fresh blockhash can still get rejected as
 * "not found" at send time, both worth guarding against:
 *
 * 1. AnchorProvider's default sendAndConfirm fetches the blockhash
 *    *immediately before* asking the wallet to sign (see sendAndConfirm in
 *    @coral-xyz/anchor's provider.ts) -- if a real wallet-extension popup
 *    sits open for longer than that blockhash's ~60-90s validity window
 *    (routine for a first-time user actually reading the approval screen),
 *    it's genuinely expired by send time.
 * 2. Third-party RPC providers (Helius included) load-balance requests
 *    across multiple backend nodes that aren't perfectly in sync with each
 *    other -- the node that answers a *simulate* (preflight) call an
 *    instant later can lag behind the node that issued the blockhash,
 *    rejecting it as unrecognized even though it's only seconds old and
 *    nothing about the user's timing was actually slow.
 *
 * skipPreflight sidesteps #2 entirely (no simulate call, so no lagging
 * node's opinion to disagree with) -- the transaction is submitted
 * directly and confirmTransaction's own polling/websocket confirmation
 * determines whether it actually landed. The retry loop remains as a
 * backstop for #1 (and for a blockhash that's expired for real, which
 * surfaces distinctly via TransactionExpiredBlockheightExceededError once
 * skipPreflight removes the false-positive simulate failures) -- each
 * retry re-invokes the whole fetch-blockhash -> sign -> send sequence from
 * scratch on the same Transaction object (the standard @solana/web3.js
 * retry idiom, since a signature is only ever valid for the exact
 * blockhash it signed, so each attempt necessarily asks the wallet to
 * sign again).
 */
class RetryingAnchorProvider extends anchor.AnchorProvider {
  async sendAndConfirm(
    tx: Transaction,
    signers?: Signer[],
    opts?: anchor.web3.ConfirmOptions
  ): Promise<string> {
    const resolvedOpts = { skipPreflight: true, ...opts };
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await super.sendAndConfirm(tx, signers, resolvedOpts);
      } catch (err) {
        if (!isBlockhashExpiredError(err) || attempt === maxAttempts) throw err;
      }
    }
    throw new Error("unreachable");
  }
}

/** Builds a Program that signs via the connected wallet-adapter wallet. */
export function programFor(wallet: SigningWallet): Program<Decexam> {
  const provider = new RetryingAnchorProvider(connection, wallet, { commitment: "confirmed" });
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

// Airdrops go through a plain public devnet Connection, not `connection`
// itself -- most third-party RPC providers (including Helius) disable
// requestAirdrop as an abuse-prone method even on devnet, so a deployed
// build pointed at one of those would otherwise fail here specifically,
// even though every other call through `connection` works fine. Locally
// (the default, unconfigured RPC_ENDPOINT), this is the very same
// surfpool instance everything else already talks to.
const airdropConnection = import.meta.env.VITE_RPC_ENDPOINT
  ? new Connection("https://api.devnet.solana.com", { commitment: "confirmed" })
  : connection;

export async function airdrop(pubkey: PublicKey, sol = 5): Promise<void> {
  const sig = await airdropConnection.requestAirdrop(pubkey, sol * LAMPORTS_PER_SOL);
  const latest = await airdropConnection.getLatestBlockhash();
  await airdropConnection.confirmTransaction({ signature: sig, ...latest });
}

export function testSessionPda(authority: PublicKey, testId: anchor.BN): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("test_session"), authority.toBuffer(), testId.toArrayLike(Buffer, "le", 8)],
    PROGRAM_ID
  )[0];
}

export function submissionPda(testSession: PublicKey, candidate: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("submission"), testSession.toBuffer(), candidate.toBuffer()],
    PROGRAM_ID
  )[0];
}

export function certificatePda(testSession: PublicKey, candidate: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("certificate"), testSession.toBuffer(), candidate.toBuffer()],
    PROGRAM_ID
  )[0];
}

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
// TestSession::space_for(1, 1, 0, 0) in programs/decexam/src/state.rs -- the
// smallest byte size any valid current-layout TestSession could have.
const MIN_TEST_SESSION_SIZE = 403;

export async function listTestSessions(): Promise<{ pubkey: PublicKey; account: TestSessionAccount }[]> {
  const coder = readOnlyProgram.coder.accounts;
  const filter = coder.memcmp("testSession");
  const resp = await connection.getProgramAccounts(PROGRAM_ID, {
    filters: [...(filter?.offset !== undefined && filter?.bytes !== undefined ? [{ memcmp: filter }] : [])],
  });

  const sessions: { pubkey: PublicKey; account: TestSessionAccount }[] = [];
  for (const { pubkey, account } of resp) {
    if (account.data.length < MIN_TEST_SESSION_SIZE) continue;
    try {
      sessions.push({ pubkey, account: coder.decode("testSession", account.data) as unknown as TestSessionAccount });
    } catch {
      // Belt-and-suspenders: the size floor above should already guarantee
      // a decodable layout, but skip rather than fail the whole list if
      // that assumption is ever wrong.
    }
  }
  return sessions.sort((a, b) => b.account.startTime.toNumber() - a.account.startTime.toNumber());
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
export async function fetchSessionEvents(sessionPda: PublicKey): Promise<DecodedSessionEvent[]> {
  const parser = new anchor.EventParser(PROGRAM_ID, readOnlyProgram.coder);
  const sigs = await connection.getSignaturesForAddress(sessionPda, { limit: 1000 });

  const events: DecodedSessionEvent[] = [];
  for (const { signature, blockTime } of sigs) {
    const tx = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    const logs = tx?.meta?.logMessages;
    if (!logs) continue;
    for (const event of parser.parseLogs(logs)) {
      events.push({ name: event.name, data: event.data as Record<string, unknown>, signature, blockTime: blockTime ?? null });
    }
  }
  // Signatures come back newest-first; preserve that order for the audit log.
  return events;
}

export async function chainTime(): Promise<number> {
  const slot = await connection.getSlot();
  const blockTime = await connection.getBlockTime(slot);
  if (blockTime === null) throw new Error("cluster returned no block time");
  return blockTime;
}

export function describeError(err: unknown): string {
  if (err instanceof anchor.AnchorError) {
    return `${err.error.errorCode.code}: ${err.error.errorMessage}`;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Sends a batch of instructions grouped into as few transactions as
 * possible. Solana caps a transaction at 1232 bytes, so arbitrarily many
 * instructions still can't always fit in one; `batchSize` chunks them into
 * one transaction per chunk (10 comfortably fits instructions this app
 * builds, with headroom).
 *
 * Deliberately signs via `wallet.signAllTransactions` and submits through
 * our own `connection` (the local validator), the same as everywhere else
 * in this app (Anchor's `.rpc()` does the same thing under the hood) --
 * NOT wallet-adapter's `sendTransaction`, which for a Wallet Standard
 * wallet like Phantom hands the transaction to the wallet to sign *and
 * submit* via whatever RPC the wallet extension itself is configured for.
 * That RPC is very likely not this app's local validator, so the wallet's
 * submission fails with an opaque "Unexpected error" even though signing
 * succeeded. Signing everything up front also means one approval prompt
 * covers every batch, not one prompt per transaction.
 *
 * Returns the number of transactions actually sent, so callers can report
 * "N signature(s)" accurately.
 */
async function buildBatchTx(
  wallet: SigningWallet,
  chunk: TransactionInstruction[]
): Promise<{ tx: Transaction; blockhash: string; lastValidBlockHeight: number }> {
  const tx = new Transaction();
  tx.add(...chunk);
  tx.feePayer = wallet.publicKey;
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  return { tx, blockhash, lastValidBlockHeight };
}

/**
 * Runs `task` over every index in `[0, count)` with at most `limit` in
 * flight at once, rethrowing the *first* failure once every task has
 * settled (rather than either stopping at the first one, which would leave
 * already-in-flight transactions in a signed-but-unconfirmed limbo, or
 * swallowing failures the way `runWithConcurrency` above deliberately does
 * for its own best-effort use case). A batch send calling this needs the
 * opposite contract: every transaction gets its chance to land, and the
 * caller still finds out if any of them didn't.
 */
async function runConcurrentlyOrThrow(count: number, limit: number, task: (index: number) => Promise<void>): Promise<void> {
  let next = 0;
  let firstError: unknown;
  const worker = async () => {
    while (next < count) {
      const i = next++;
      try {
        await task(i);
      } catch (err) {
        firstError ??= err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, count) }, worker));
  if (firstError !== undefined) throw firstError;
}

export async function sendInBatches(
  wallet: SigningWallet,
  instructions: TransactionInstruction[],
  batchSize = 10,
  // Fired once per transaction right after it's actually sent (before
  // confirmation) -- lets a caller like a transaction-confirmation modal
  // show a real signature/Explorer link as soon as one exists, rather than
  // waiting for every chunk in the batch to fully confirm first. Chunks now
  // confirm concurrently (see below), so calls to this can interleave
  // across chunks rather than strictly following chunk order -- every
  // chunk still fires it exactly once, which is all any caller relies on.
  onSignature?: (signature: string) => void,
  // How many chunks may be in flight (sent-but-not-yet-confirmed) at once.
  // The previous version of this function sent and fully confirmed one
  // 10-instruction transaction at a time -- correct, but for a roster large
  // enough to need thousands of chunks, that serial round-trip is the
  // difference between minutes and hours of wall-clock time (each
  // `confirmTransaction` call blocks the next chunk from even being sent).
  // Bounded rather than unbounded: firing all chunks at once would burst
  // an already rate-limited RPC provider exactly the way `runWithConcurrency`
  // above exists to prevent. 8 is a conservative starting point, not a
  // measured optimum -- tune it against whatever RPC provider is actually
  // in use if this becomes the bottleneck at real scale.
  concurrency = 8
): Promise<number> {
  const chunks: TransactionInstruction[][] = [];
  for (let i = 0; i < instructions.length; i += batchSize) {
    chunks.push(instructions.slice(i, i + batchSize));
  }

  const built = await Promise.all(chunks.map((chunk) => buildBatchTx(wallet, chunk)));
  const signed = await wallet.signAllTransactions(built.map((b) => b.tx));

  await runConcurrentlyOrThrow(signed.length, concurrency, async (i) => {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        // skipPreflight for the same reason as RetryingAnchorProvider above:
        // avoids a lagging RPC-provider node's simulate call falsely
        // rejecting a blockhash the node that issued it considers fine.
        const signature = await connection.sendRawTransaction(signed[i].serialize(), { skipPreflight: true });
        onSignature?.(signature);
        await connection.confirmTransaction(
          { signature, blockhash: built[i].blockhash, lastValidBlockHeight: built[i].lastValidBlockHeight },
          "confirmed"
        );
        return;
      } catch (err) {
        if (!isBlockhashExpiredError(err) || attempt === maxAttempts) throw err;
        // Same blockhash-expiry idiom as RetryingAnchorProvider above: the
        // batch-signed signature for this transaction is only valid for
        // the blockhash it was signed against, so a retry re-fetches a
        // fresh one and asks the wallet to sign just this one transaction
        // again (not the whole batch -- the others already sent fine).
        built[i] = await buildBatchTx(wallet, chunks[i]);
        signed[i] = await wallet.signTransaction(built[i].tx);
      }
    }
  });
  return signed.length;
}

/**
 * Solana Explorer link for a transaction signature -- branches the same way
 * `airdropConnection` does: a deployed build (VITE_RPC_ENDPOINT set) is
 * assumed to be pointed at devnet, while local dev (unset, surfpool on
 * 127.0.0.1) needs Explorer's "custom" cluster pointed at that RPC URL
 * directly, since Explorer has no built-in notion of a local validator.
 */
export function explorerUrl(signature: string): string {
  return import.meta.env.VITE_RPC_ENDPOINT
    ? `https://explorer.solana.com/tx/${signature}?cluster=devnet`
    : `https://explorer.solana.com/tx/${signature}?cluster=custom&customUrl=${encodeURIComponent(RPC_ENDPOINT)}`;
}

export function statusLabel(status: unknown): string {
  if (status && typeof status === "object") {
    const key = Object.keys(status as object)[0];
    if (key) return key;
  }
  return String(status);
}
