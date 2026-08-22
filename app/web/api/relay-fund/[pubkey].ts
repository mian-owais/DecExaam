import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import bs58 from "bs58";

// Fixed, server-controlled amount -- never attacker-influenced. Sized for
// the worst case this program can ever charge a student: a CandidateSubmission
// at MAX_QUESTIONS (0.0140105 SOL rent, unaffected by the per-session dynamic
// sizing in state.rs since 50 questions *is* the ceiling) plus up to 51
// transaction fees (50 submit_answer + 1 submit_test, 0.000005 SOL each) --
// about 0.0143 SOL -- with headroom for a typical smaller session to leave
// something behind rather than needing a second top-up mid-exam. Deliberately
// not 0.1 SOL: that flat amount (this relay's original value) stranded ~86%
// of every transfer in a disposable, never-swept-back derived keypair, which
// only costs nothing because devnet SOL is worthless -- on mainnet it would
// mean provisioning roughly 7x the treasury capital actually consumed, per
// student, forever.
const FUND_LAMPORTS = 0.02 * LAMPORTS_PER_SOL;
const ALREADY_FUNDED_THRESHOLD = 0.015 * LAMPORTS_PER_SOL;

// A plain public devnet RPC, not Helius -- this is a one-off transfer, not
// a high-frequency read path, and keeps this relay independent of the
// frontend's own RPC configuration.
const RELAY_RPC = "https://api.devnet.solana.com";

/**
 * Replaces the public devnet airdrop faucet (which rate-limits per IP and
 * has no per-app quota of its own) as the funding source for the hidden,
 * roll-number-derived student keypairs (see studentIdentity.ts). Instead of
 * every visiting browser competing for the same shared public faucet quota,
 * each gets a small transfer from a dedicated treasury wallet funded once,
 * server-side, out of band. Idempotent by balance check, so repeated calls
 * for an already-funded address are cheap no-ops rather than accumulating
 * transfers.
 *
 * Known limitation, accepted for a free testing deployment: this endpoint
 * doesn't verify the requested pubkey is actually a legitimate
 * session-derived student address (that would require duplicating the
 * session-lookup + derivation logic server-side). A determined caller could
 * spam arbitrary fresh addresses to drain the treasury faster than the
 * balance-check idempotency helps with. The treasury is a small, separately
 * funded wallet (not the deploy authority), so the blast radius of abuse is
 * capped at whatever it holds.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    res.status(405).send("method not allowed");
    return;
  }

  const rawPubkey = req.query.pubkey;
  const pubkeyStr = Array.isArray(rawPubkey) ? rawPubkey[0] : rawPubkey;
  let target: PublicKey;
  try {
    target = new PublicKey(pubkeyStr ?? "");
  } catch {
    res.status(400).json({ error: "bad pubkey" });
    return;
  }

  const secretKeyB58 = process.env.RELAYER_SECRET_KEY;
  if (!secretKeyB58) {
    res.status(500).json({ error: "relayer not configured" });
    return;
  }
  const treasury = Keypair.fromSecretKey(bs58.decode(secretKeyB58));

  const connection = new Connection(RELAY_RPC, { commitment: "confirmed" });

  const balance = await connection.getBalance(target);
  if (balance >= ALREADY_FUNDED_THRESHOLD) {
    res.status(200).json({ funded: false, reason: "already funded", balance });
    return;
  }

  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: treasury.publicKey, toPubkey: target, lamports: FUND_LAMPORTS })
  );
  const signature = await connection.sendTransaction(tx, [treasury], { skipPreflight: true });
  const latest = await connection.getLatestBlockhash();
  await connection.confirmTransaction({ signature, ...latest }, "confirmed");

  res.status(200).json({ funded: true, signature, lamports: FUND_LAMPORTS });
}
