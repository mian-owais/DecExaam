import { PublicKey } from "@solana/web3.js";
import { BorshCoder } from "@coral-xyz/anchor";
import { convertIdlToCamelCase } from "@coral-xyz/anchor/dist/cjs/idl.js";
import idl from "./idl/decexam.json";
import { testSessionSize } from "./rentEstimate";

/**
 * Decodes the program's accounts and events.
 *
 * ## Why a discriminator check rather than try/catch
 *
 * Decoding a size-mismatched account can make Borsh misread a
 * length-prefixed field (a `Vec` or `String`) as a garbage huge number and
 * hang trying to consume it. A `try/catch` does not catch a hang, and a
 * wrong-but-plausible decode is worse than a throw: it produces an object
 * whose fields are silently nonsense. So the type is read from Anchor's
 * 8-byte account discriminator -- derived from the struct *name*, so two
 * account types cannot be confused -- and a size floor is applied, before
 * anything is decoded. Anything that fails either returns `null`, so one
 * bad account never takes out a list.
 *
 * ## Why this builds its own coder
 *
 * Deliberately does NOT import `readOnlyProgram` from solana.ts. That
 * module reaches rpcConfig.ts, which reads `import.meta.env` and so only
 * runs inside Vite -- the exact trap studentKeypair.ts was split out of
 * rollNumber.ts to avoid. Decoding needs no connection, no provider and no
 * cluster, so it must stay importable from plain Node: the scripts check
 * this logic against real on-chain accounts, and the unit tests run under
 * `node --test`.
 *
 * A `BorshCoder` over the IDL is all that is required, and it is the same
 * coder `readOnlyProgram` builds internally, so discriminators and
 * decoding cannot drift between the two.
 *
 * ## Accounts from earlier versions of the program
 *
 * The deployed program still holds accounts from an earlier layout
 * (`TestSession`, `CandidateSubmission`, `Certificate`). The app no longer
 * reads or writes them: they fail the discriminator check here and decode
 * to `null`, exactly like any other account that is not a current session.
 * `isLegacySession` exists only so the few pages a person can reach from an
 * old link or printed certificate can say *why* nothing is there, rather
 * than reporting a confusing "not found".
 */

/**
 * The IDL is converted to camelCase before the coder is built, and that is
 * not cosmetic.
 *
 * `src/idl/decexam.json` is Anchor's raw output, which names fields in
 * snake_case (`key_revealed`, `start_time`). A `BorshCoder` built straight
 * from it decodes to snake_case keys -- while every type in hooks.ts and
 * every consuming component expects camelCase. `anchor.Program` applies
 * this same conversion internally, which is why `readOnlyProgram`'s coder
 * has always produced camelCase and this one initially did not.
 *
 * The failure mode is why it is called out here rather than left implicit:
 * decoding still *succeeds*, it just returns an object whose every
 * expected field is `undefined`. Nothing throws, `tsc` cannot see it (the
 * decode sites cast through `as unknown as`), and a test that only checks
 * a decode "worked" passes. It was caught only by recomputing a commitment
 * against a real on-chain account and finding `keyRevealed` undefined where
 * `key_revealed` was `true`. It also renames the *accounts*, which is why
 * they are spelled camelCase below.
 */
const coder = new BorshCoder(convertIdlToCamelCase(idl as never) as never);

function discriminatorFor(name: string): Uint8Array {
  return coder.accounts.accountDiscriminator(name);
}

function startsWith(data: Uint8Array, prefix: Uint8Array): boolean {
  if (data.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (data[i] !== prefix[i]) return false;
  return true;
}

/**
 * Smallest a session can be: one signer, one question, empty name and URI.
 * Guards the garbage-length hang described above -- an account too short to
 * be a session is rejected before Borsh sees it.
 *
 * **Erring high is not safe.** A floor above the true minimum does not fail
 * loudly; it silently drops legitimate accounts from whatever list is being
 * built. An earlier hardcoded value was 45 bytes too high (it cited a
 * four-argument call to a five-argument function) and quietly hid every
 * small session from the "pick a session" list. So it is derived from the
 * shared size formula, which is pinned against what Borsh actually writes
 * on both sides (rentEstimate.property.test.ts and
 * programs/decexam/tests/min_sizes.rs).
 */
export const MIN_TEST_SESSION_SIZE = testSessionSize({ numSigners: 1, questionCount: 1, nameLen: 0, uriLen: 0 });

/** Whether `data` is a current-layout session account. */
export function isSession(data: Buffer | Uint8Array): boolean {
  return startsWith(data, discriminatorFor("testSessionV2"));
}

/** Whether `data` is a current-layout candidate submission. */
export function isSubmission(data: Buffer | Uint8Array): boolean {
  return startsWith(data, discriminatorFor("candidateSubmissionV2"));
}

/**
 * Decodes a session account, or null if it is not a current one (wrong
 * type, too short, or undecodable). Never throws: callers iterate
 * `getProgramAccounts` results or poll a single account, and one bad
 * account must not take out the list or blank a page mid-exam.
 */
export function decodeSession(data: Buffer | Uint8Array): Record<string, unknown> | null {
  if (!isSession(data) || data.length < MIN_TEST_SESSION_SIZE) return null;
  try {
    return coder.accounts.decode("testSessionV2", data as Buffer) as unknown as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** As `decodeSession`, for a candidate's submission. */
export function decodeSubmission(data: Buffer | Uint8Array): Record<string, unknown> | null {
  if (!isSubmission(data)) return null;
  try {
    return coder.accounts.decode("candidateSubmissionV2", data as Buffer) as unknown as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * `sha256("account:TestSession")[..8]`, written out.
 *
 * This is the discriminator of the superseded session layout, and it is
 * hardcoded because the current IDL no longer needs the type for anything
 * else -- a recomputed value would quietly agree with whatever the IDL
 * contained, including after it was removed. Pinned by
 * accountDecode.property.test.ts against a real account captured from
 * devnet.
 */
const LEGACY_SESSION_DISCRIMINATOR = new Uint8Array([0xfb, 0x43, 0x01, 0x9f, 0x2b, 0x90, 0x9f, 0xdb]);

/**
 * Whether `data` is a session from the superseded layout.
 *
 * Used for messaging only. Such an account is never decoded or acted on;
 * this lets a results or certificate page say "this exam was created with
 * an earlier version of DecExam, which is no longer supported" instead of
 * the misleading "not registered" it would otherwise show.
 */
export function isLegacySession(data: Buffer | Uint8Array): boolean {
  return startsWith(data, LEGACY_SESSION_DISCRIMINATOR);
}

/**
 * What to tell someone who reaches an exam from the superseded layout.
 * Shared so every page says the same thing.
 */
export const LEGACY_SESSION_MESSAGE =
  "This exam was created with an earlier version of DecExam that is no longer supported, so it can't be opened here.";

/**
 * Decodes a session, or throws the right explanation: the legacy message
 * for a superseded layout, a generic one for anything else. For call sites
 * that cannot continue without a session and want one error path.
 */
export function requireSession(data: Buffer | Uint8Array): Record<string, unknown> {
  const decoded = decodeSession(data);
  if (decoded) return decoded;
  throw new Error(isLegacySession(data) ? LEGACY_SESSION_MESSAGE : "could not read this test's account");
}

/** The memcmp filter selecting sessions, for `getProgramAccounts`. */
export function sessionMemcmp() {
  return coder.accounts.memcmp("testSessionV2");
}

/** The memcmp filter selecting candidate submissions. */
export function submissionMemcmp() {
  return coder.accounts.memcmp("candidateSubmissionV2");
}

/* ------------------------------------------------------------------ */
/* Submission owners: roll number -> candidate pubkey                  */
/* ------------------------------------------------------------------ */

/**
 * Byte offsets inside a `CandidateSubmissionV2` (state.rs), after the
 * 8-byte discriminator: `layout_version` u8 @8, `candidate` @9..41,
 * `test_session` @41..73, `roll_number` u32 @73..77.
 *
 * Kept here, beside the decoding, and not in the component that uses them,
 * for two reasons. They are a property of the account layout, so a field
 * added before them has to move them -- and having them next to the other
 * layout knowledge makes that hard to miss. And this module is importable
 * from plain Node, which is what lets the scripts check them against real
 * accounts instead of trusting the arithmetic.
 */
export const SUBMISSION_SESSION_OFFSET = 41;
/** Start of the slice that covers candidate, test_session and roll_number. */
export const SUBMISSION_OWNER_SLICE = { offset: 9, length: 68 } as const;

/**
 * Reads `(candidate, rollNumber)` out of the `SUBMISSION_OWNER_SLICE` bytes
 * of a submission. Returns null for a slice of the wrong length rather than
 * reading past it.
 */
export function parseSubmissionOwner(slice: Uint8Array): { candidate: PublicKey; rollNumber: number } | null {
  if (slice.length !== SUBMISSION_OWNER_SLICE.length) return null;
  const view = new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
  return {
    candidate: new PublicKey(slice.subarray(0, 32)),
    // 73 (roll_number) - 9 (slice start) = 64
    rollNumber: view.getUint32(64, true),
  };
}

/**
 * Decodes one Anchor event from `base64(discriminator || borsh)`, or null
 * if it is not one of this program's events.
 *
 * Lives here, with the coder, so event decoding and account decoding share
 * one IDL conversion. The camelCase conversion matters for events exactly
 * as it does for accounts: a coder built from the raw JSON IDL decodes to
 * snake_case keys, and the failure is silent.
 */
export function decodeProgramEvent(base64: string): { name: string; data: Record<string, unknown> } | null {
  try {
    const event = coder.events.decode(base64);
    return event ? { name: event.name, data: event.data as Record<string, unknown> } : null;
  } catch {
    return null;
  }
}
