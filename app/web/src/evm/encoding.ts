/**
 * The byte-level bridge between EVM values and the formats the exam's
 * cryptography was defined in.
 *
 * The commitment and Merkle formats are unchanged from the Solana
 * program: SHA-256, little-endian integers, and 32-byte identity fields.
 * Two things differ on the EVM and both are handled here, so
 * `merkleResults.ts` and `answerKey.ts` run exactly as they did:
 *
 *   - a session is identified by a bytes32 id, not a PDA;
 *   - a candidate is a 20-byte address, which goes into the 32-byte
 *     candidate field left-padded with zeros.
 *
 * Node-safe, and pinned to the contract by evm.property.test.ts.
 */

import { getAddress, getBytes, hexlify, sha256 as ethersSha256, solidityPacked } from "ethers";

/** Domain tag of `DecExam.sessionIdOf`. */
const SESSION_ID_DOMAIN = "DECEXAM_SESSION_V1";

/**
 * The id of the session `authority` creates with `testId`, computed
 * offline. Mirrors `DecExam.sessionIdOf`:
 * sha256(domain || chainId u256 || contract || authority || testId u64).
 *
 * The chain id and contract address are part of it for the reason a PDA
 * depends on its program id: an id, and so a result leaf, is never valid
 * against another deployment.
 */
export function computeSessionId(
  chainId: number | bigint,
  contract: string,
  authority: string,
  testId: number | bigint
): string {
  return ethersSha256(
    solidityPacked(
      ["string", "uint256", "address", "address", "uint64"],
      [SESSION_ID_DOMAIN, chainId, contract, authority, testId]
    )
  );
}

const SESSION_ID_RE = /^0x[0-9a-fA-F]{64}$/;

/** Whether a route parameter, QR payload or API key is a well-formed session id. */
export function isSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_RE.test(value);
}

/** Canonical (lowercase) form, for use as a storage or database key. */
export function normalizeSessionId(value: string): string {
  if (!isSessionId(value)) throw new Error(`not a session id: ${value}`);
  return value.toLowerCase();
}

/** The 32 raw bytes of a session id, as the leaf and the exam-key salt use them. */
export function sessionIdBytes(sessionId: string): Uint8Array {
  return getBytes(normalizeSessionId(sessionId));
}

/**
 * An address in the 32-byte candidate field of a result leaf: twelve zero
 * bytes, then the twenty address bytes. Mirrors `ResultsMerkle.addressWord`.
 */
export function addressWord(address: string): Uint8Array {
  const out = new Uint8Array(32);
  out.set(getBytes(getAddress(address)), 12);
  return out;
}

/** The inverse of `addressWord`, checksummed. Throws if the padding is not zero. */
export function addressFromWord(word: Uint8Array): string {
  if (word.length !== 32 || word.subarray(0, 12).some((b) => b !== 0)) {
    throw new Error("not a left-padded address word");
  }
  return getAddress(hexlify(word.subarray(12)));
}

export function toHex(bytes: Uint8Array): string {
  return hexlify(bytes);
}

export function fromHex(hex: string): Uint8Array {
  return getBytes(hex);
}
