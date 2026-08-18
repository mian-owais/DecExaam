import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  type TransactionInstruction,
  type VersionedTransaction,
} from "@solana/web3.js";
import type { Decexam } from "../../../target/types/decexam";
import idl from "../../../target/idl/decexam.json";
import type { TestSessionAccount } from "./hooks";

/**
 * Read from the IDL rather than hardcoded separately -- `target/` (including
 * the program's deploy keypair) is gitignored, so every fresh clone that
 * runs `anchor build` gets its own randomly generated program keypair and
 * therefore its own actual on-chain program ID. A hardcoded literal here
 * would silently drift from that, and PDAs derived from the wrong program
 * ID point at accounts that don't exist (`AccountNotInitialized`) even
 * though the program itself is invoked correctly, since Anchor's own
 * client-side account auto-resolution (e.g. in `initializeTestSession`)
 * already reads the program ID from this same IDL. Reading it once here
 * keeps every PDA helper in this file consistent with that, regardless of
 * which keypair actually got deployed locally.
 */
export const PROGRAM_ID = new PublicKey(idl.address);

// Points directly at the local surfpool instance -- no cloudflared tunnel
// in the loop, so nothing to keep alive or go stale. Only reachable from
// this same machine; phone/other-device testing needs a tunnel again
// (`cloudflared tunnel --url http://localhost:8899`, then update this and
// WS_ENDPOINT below to the printed URLs). "127.0.0.1" also happens to
// satisfy wallet-standard's getChainForEndpoint() regex, correctly
// declaring "localnet" to a connecting wallet instead of silently
// defaulting to "mainnet".
export const RPC_ENDPOINT = "http://127.0.0.1:8899";

// surfpool serves its pub/sub WebSocket (used by connection.confirmTransaction
// to learn when a signature lands) on a *separate* port from the JSON-RPC
// HTTP port -- Connection can't infer that on its own, so without this it
// silently never learns of confirmation and always times out at 30s even
// when the transaction actually landed.
const WS_ENDPOINT = "ws://127.0.0.1:8900";

export const connection = new Connection(RPC_ENDPOINT, { commitment: "confirmed", wsEndpoint: WS_ENDPOINT });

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

/** Builds a Program that signs via the connected wallet-adapter wallet. */
export function programFor(wallet: SigningWallet): Program<Decexam> {
  const provider = new anchor.AnchorProvider(connection, wallet, { commitment: "confirmed" });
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

export async function airdrop(pubkey: PublicKey, sol = 5): Promise<void> {
  const sig = await connection.requestAirdrop(pubkey, sol * LAMPORTS_PER_SOL);
  const latest = await connection.getLatestBlockhash();
  await connection.confirmTransaction({ signature: sig, ...latest });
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
 * `init` allocates a TestSession's full declared space up front and never
 * reallocates it, so every account created under a given program version
 * has an identical byte size regardless of its actual content (number of
 * signers, question count, etc.) -- filtering by `dataSize` server-side,
 * before any decoding happens, is a cheap and exact way to only ever see
 * accounts matching the *current* layout.
 */
// 8 (discriminator) + TestSession::INIT_SPACE in programs/decexam/src/state.rs
// -- NOT the same as the Anchor JS coder's own `.size()`, which computes
// each Vec/String field as if empty (ignoring `#[max_len(...)]` entirely)
// and so undercounts by thousands of bytes. `init` allocates this exact
// amount up front regardless of actual content, so every account under
// the current program version has precisely this many bytes; keep this
// number in sync by hand whenever TestSession's fields change.
// 4007 + 32 (registration_secret_hash: [u8; 32])
const TEST_SESSION_ACCOUNT_SIZE = 4039;

export async function listTestSessions(): Promise<{ pubkey: PublicKey; account: TestSessionAccount }[]> {
  const coder = readOnlyProgram.coder.accounts;
  const filter = coder.memcmp("testSession");
  const resp = await connection.getProgramAccounts(PROGRAM_ID, {
    filters: [
      ...(filter?.offset !== undefined && filter?.bytes !== undefined ? [{ memcmp: filter }] : []),
      { dataSize: TEST_SESSION_ACCOUNT_SIZE },
    ],
  });

  const sessions: { pubkey: PublicKey; account: TestSessionAccount }[] = [];
  for (const { pubkey, account } of resp) {
    try {
      sessions.push({ pubkey, account: coder.decode("testSession", account.data) as unknown as TestSessionAccount });
    } catch {
      // Belt-and-suspenders: the dataSize filter above should already
      // guarantee a decodable layout, but skip rather than fail the whole
      // list if that assumption is ever wrong.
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
export async function sendInBatches(
  wallet: SigningWallet,
  instructions: TransactionInstruction[],
  batchSize = 10
): Promise<number> {
  const pending: { tx: Transaction; blockhash: string; lastValidBlockHeight: number }[] = [];
  for (let i = 0; i < instructions.length; i += batchSize) {
    const chunk = instructions.slice(i, i + batchSize);
    const tx = new Transaction();
    tx.add(...chunk);
    tx.feePayer = wallet.publicKey;
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
    tx.recentBlockhash = blockhash;
    pending.push({ tx, blockhash, lastValidBlockHeight });
  }

  const signed = await wallet.signAllTransactions(pending.map((p) => p.tx));
  for (let i = 0; i < signed.length; i++) {
    const signature = await connection.sendRawTransaction(signed[i].serialize());
    await connection.confirmTransaction(
      { signature, blockhash: pending[i].blockhash, lastValidBlockHeight: pending[i].lastValidBlockHeight },
      "confirmed"
    );
  }
  return signed.length;
}

export function statusLabel(status: unknown): string {
  if (status && typeof status === "object") {
    const key = Object.keys(status as object)[0];
    if (key) return key;
  }
  return String(status);
}
