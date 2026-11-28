/**
 * Recovering a session's result leaves from the chain, and turning them
 * into proofs.
 *
 * The work is done by evm/results.ts. This file keeps the names the rest
 * of the app has always imported (`ResultTree`, `LeafEvent`,
 * `proofForRoll`, ...) pointing at it, so the pages that render results
 * and certificates read as they did.
 *
 * ## Why events are still the source
 *
 * `publishResults` stores one 32-byte root. The leaves behind it -- each
 * student's answers, timestamps, name and score -- live in the candidate
 * records, which `closeCandidate` deletes once the dispute window has
 * passed, and which **anyone** may close. After that the root is all that
 * remains in contract storage, and a root alone proves nothing.
 *
 * Each leaf is also emitted as a `ResultLeafAppended` event when it is
 * scored, so the chain's log is the durable copy. And it is the *only*
 * place the leaf's **index** is recorded: a proof needs the leaves in the
 * order they were appended, which is the order scoring happened to run.
 *
 * ## What got simpler
 *
 * On Solana the event was a self-CPI buried in each transaction's inner
 * instructions, found by walking the session's whole signature history
 * and decoding every transaction. Here it is an ordinary log with the
 * session id indexed: one `eth_getLogs` filter, walked in block windows
 * (`queryInWindows`) because public RPC endpoints cap the span of a
 * single call.
 *
 * Node-safe: the contract handle and the block range are arguments.
 */

export {
  assembleResultTree,
  fetchResultLeaves as fetchResultLeafEvents,
  loadResultTree,
  proofForRoll,
  queryInWindows,
  verifyResultOnChain,
  verifyResultProof,
  EvmResultTreeError as ResultTreeError,
} from "./evm/results";

export type {
  /** One result leaf with its index and the candidate's address. `candidate` is the same address as the 32-byte leaf field. */
  EvmLeaf as LeafEvent,
  EvmResultProof as ResultProof,
  EvmResultTree as ResultTree,
} from "./evm/results";

/**
 * The block span a log search covers: from `fromBlock` to `toBlock` (the
 * chain head when omitted), in windows of at most `maxLogRange` blocks.
 * chain.ts exports `LOG_RANGE` (the whole deployment) and
 * `resultLogRange(session)` (just the blocks a published test's leaves can
 * be in).
 */
export type LogRange = { fromBlock: number; toBlock?: number; maxLogRange: number };
