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

/** Returns the on-chain authority (base58) for a test, or null if it doesn't exist / isn't decodable. */
export async function fetchTestSessionAuthority(testPda: string): Promise<string | null> {
  try {
    const program = readOnlyProgram();
    const acc = await program.account.testSession.fetch(new PublicKey(testPda));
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
    const acc = await program.account.testSession.fetch(new PublicKey(testPda));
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
