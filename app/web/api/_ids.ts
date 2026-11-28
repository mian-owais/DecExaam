/**
 * The three identifier shapes every handler accepts from a client: a wallet
 * address, a session id and a transaction hash. All are hex, and hex is
 * case-insensitive -- `0xAbC...` and `0xabc...` are the same wallet -- so
 * each parser returns the **lowercase** form, and that is the only form
 * this API ever writes to Postgres, puts in a JWT, or compares.
 *
 * That last part is the point of having one module for it. `test_pda` is a
 * primary key and `created_by_wallet` is compared with `eq()`: a row written
 * under a checksummed address and looked up under a lowercase one is simply
 * not found, and "you are not the creator of this test" is a confusing way
 * to learn about letter case. Normalising at the boundary means nothing
 * downstream has to remember to.
 *
 * Dependency-free on purpose (no `ethers`), so the handlers that only need
 * to validate an id -- api/students, api/tests/[pda]/audit -- do not pay
 * for loading a chain library on a cold start. The session-id pattern is
 * the same one src/evm/encoding.ts's `isSessionId` uses.
 *
 * Column and field names still say `pda`, `pubkey` and `txSignature`. They
 * are plain text columns and JSON keys carried over from the Solana
 * program, kept so the schema and the client contract did not have to move
 * in the same change.
 */

const WALLET_RE = /^0x[0-9a-fA-F]{40}$/;
const SESSION_ID_RE = /^0x[0-9a-fA-F]{64}$/;
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

/** A query parameter as one string: Vercel hands back an array when it is repeated. */
export function firstParam(raw: unknown): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" ? value : undefined;
}

/** A `0x` + 40 hex wallet address, lowercased, or null if it is not one. */
export function parseWallet(value: unknown): string | null {
  return typeof value === "string" && WALLET_RE.test(value) ? value.toLowerCase() : null;
}

/** A `0x` + 64 hex session id (the contract's bytes32), lowercased, or null. */
export function parseSessionId(value: unknown): string | null {
  return typeof value === "string" && SESSION_ID_RE.test(value) ? value.toLowerCase() : null;
}

/** A `0x` + 64 hex transaction hash, lowercased, or null. */
export function parseTxHash(value: unknown): string | null {
  return typeof value === "string" && TX_HASH_RE.test(value) ? value.toLowerCase() : null;
}

/**
 * Whether two wallet strings name the same account.
 *
 * Both sides are lowercased here even though everything this API stores is
 * already lowercase: one side is often a chain read or a row written by
 * something else (a script, a manual fix), and an ownership check is the
 * wrong place to depend on every writer having normalised.
 */
export function sameWallet(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}
