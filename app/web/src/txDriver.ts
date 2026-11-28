/**
 * Sending transactions and reporting what became of them.
 *
 * The EVM successor of solana.ts's send/confirm driver, and a great deal
 * smaller: there is no blockhash to expire, no nonce account to
 * provision, no priority fee to bid and no rebroadcast loop. A
 * transaction is handed to the wallet, and either its receipt arrives or
 * it does not. What survives is the reporting -- the progress shape the
 * UI renders and the landed / failed / unknown distinction callers rely
 * on to resume a half-finished batch safely.
 *
 * Node-safe: it never touches a provider of its own, only the
 * transaction it is handed. Pages import it through chain.ts.
 */

import { isError } from "ethers";
import { describeError as describePlainError } from "./errors";
import { describeError } from "./chainErrors";

export type ChunkStatus = "landed" | "failed" | "unknown";

export type ChunkOutcome = {
  status: ChunkStatus;
  /** Hash of the transaction, or null if it was never broadcast. */
  txHash: string | null;
  error?: Error;
};

export type BatchPhase = "preparing" | "signing" | "sending" | "confirming" | "done";

/**
 * Where a multi-transaction action has got to. The shape is the one the
 * Solana driver reported, so BatchProgressPanel reads it unchanged.
 *
 * `signing` means the wallet is being asked to approve transaction
 * `sent + 1` of `totalChunks`. Unlike Solana there is no "sign all": a
 * browser wallet approves each transaction as it is sent, which is why
 * the helpers in evm/batching.ts pack a class into as few as a block
 * allows.
 */
export type BatchProgress = {
  phase: BatchPhase;
  totalChunks: number;
  /** Transactions broadcast so far. */
  sent: number;
  landed: number;
  /** Transactions that failed or could not be resolved. */
  failed: number;
  totalItems: number;
  landedItems: number;
};

/**
 * What `exam.someMethod(...)` resolves to, reduced to what the driver
 * needs. An ethers `ContractTransactionResponse` satisfies it.
 *
 * `provider` is the one the transaction was broadcast through. It is
 * used for a single last receipt lookup when waiting fails, so the
 * question "did it land?" is put to the same node that accepted it.
 */
export type SentTransaction<R extends { hash: string } = { hash: string }> = {
  hash: string;
  wait(confirms?: number, timeout?: number): Promise<R | null>;
  provider?: { getTransactionReceipt(hash: string): Promise<{ status: number | null } | null> } | null;
};

/**
 * How long to wait for a broadcast transaction's receipt before reporting
 * it as unresolved. Avalanche finalizes in a couple of seconds; a
 * transaction still unmined after this was underpriced or dropped.
 */
const RECEIPT_TIMEOUT_MS = 120_000;

function asError(err: unknown): Error {
  return err instanceof Error ? err : new Error(describePlainError(err));
}

/**
 * Sends one transaction and waits for its receipt.
 *
 *   const receipt = await sendTx(() => examFor(signer).approveUnlock(sessionId));
 *
 * `send` is a thunk so the progress callback can report `signing` before
 * the wallet prompt opens. Throws if the wallet refuses, the call
 * reverts, or no receipt arrives; `describeError` explains each.
 */
export async function sendTx<R extends { hash: string }>(
  send: () => Promise<SentTransaction<R>>,
  opts: { onProgress?: (progress: BatchProgress) => void; onHash?: (txHash: string) => void } = {}
): Promise<R> {
  const result = await sendChunks([null], 1, async () => send(), {
    onProgress: opts.onProgress,
    onHash: opts.onHash ? (hash) => opts.onHash?.(hash) : undefined,
  });
  const outcome = result.chunkOutcomes[0];
  if (outcome.status !== "landed" || !outcome.receipt) {
    throw outcome.error ?? new Error("the network did not confirm the transaction");
  }
  return outcome.receipt as R;
}

export type BatchSendResult<R extends { hash: string } = { hash: string }> = {
  chunkOutcomes: (ChunkOutcome & { receipt?: R })[];
  /** `itemStatus[i]` is the fate of `items[i]`. */
  itemStatus: ChunkStatus[];
  /** The transaction `items[i]` went out in, or null if it was never sent. */
  txHashForItem: (string | null)[];
  /** Every transaction that was broadcast, in order. */
  txHashes: string[];
  chunkCount: number;
};

/**
 * Sends `items` as a sequence of transactions of at most `chunkSize`
 * each, reporting progress, and returns what became of every item.
 *
 * Chunks go out one at a time and the sequence stops at the first that
 * does not land: a later chunk would only raise another wallet prompt for
 * work that depends on the one that just failed. Chunks never attempted
 * are reported `failed` with `txHash: null`.
 *
 * It does not throw for a chunk that fails -- the outcome says so, and
 * `assertBatchLanded` turns that into an exception for callers that want
 * one. A chunk becomes `unknown`, never `failed`, when it was broadcast
 * and its receipt could not be obtained: "we stopped waiting" and "it did
 * not happen" are different facts, and treating one as the other is what
 * sends an already-registered class round for a second registration.
 */
export async function sendChunks<T, R extends { hash: string }>(
  items: readonly T[],
  chunkSize: number,
  send: (part: T[], chunkIndex: number) => Promise<SentTransaction<R>>,
  opts: {
    onProgress?: (progress: BatchProgress) => void;
    onHash?: (txHash: string, chunkIndex: number) => void;
  } = {}
): Promise<BatchSendResult<R>> {
  if (chunkSize < 1) throw new Error("chunk size must be at least 1");
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) chunks.push(items.slice(i, i + chunkSize));

  const chunkOutcomes: (ChunkOutcome & { receipt?: R })[] = [];
  let sent = 0;
  const emit = (phase: BatchPhase) => {
    if (!opts.onProgress) return;
    let landed = 0;
    let failed = 0;
    let landedItems = 0;
    chunkOutcomes.forEach((o, i) => {
      if (o.status === "landed") {
        landed++;
        landedItems += chunks[i].length;
      } else {
        failed++;
      }
    });
    opts.onProgress({ phase, totalChunks: chunks.length, sent, landed, failed, totalItems: items.length, landedItems });
  };

  for (let i = 0; i < chunks.length; i++) {
    const previous = chunkOutcomes[i - 1];
    if (previous && previous.status !== "landed") {
      chunkOutcomes.push({
        status: "failed",
        txHash: null,
        error: new Error("not sent, because an earlier transaction in this batch did not go through"),
      });
      continue;
    }

    emit("signing");
    let tx: SentTransaction<R>;
    try {
      tx = await send(chunks[i], i);
    } catch (err) {
      // Refused in the wallet, or the node's pre-flight estimate reverted.
      // Either way nothing was broadcast.
      chunkOutcomes.push({ status: "failed", txHash: null, error: asError(err) });
      continue;
    }
    sent++;
    opts.onHash?.(tx.hash, i);
    emit("confirming");

    try {
      const receipt = await tx.wait(1, RECEIPT_TIMEOUT_MS);
      if (!receipt) throw new Error("the transaction was dropped before it was mined");
      chunkOutcomes.push({ status: "landed", txHash: tx.hash, receipt });
    } catch (err) {
      chunkOutcomes.push(await resolveAfterFailedWait<R>(tx, err));
    }
    emit("confirming");
  }

  emit("done");

  const itemStatus: ChunkStatus[] = [];
  const txHashForItem: (string | null)[] = [];
  chunkOutcomes.forEach((outcome, i) => {
    for (let j = 0; j < chunks[i].length; j++) {
      itemStatus.push(outcome.status);
      txHashForItem.push(outcome.txHash);
    }
  });
  return {
    chunkOutcomes,
    itemStatus,
    txHashForItem,
    txHashes: chunkOutcomes.map((o) => o.txHash).filter((h): h is string => h !== null),
    chunkCount: chunks.length,
  };
}

/**
 * Decides what a broadcast transaction's fate was after waiting for it
 * threw. A revert is definite. Anything else (a timeout, a dropped
 * connection) says nothing about the transaction, so the chain is asked
 * once more before it is reported as unresolved.
 */
async function resolveAfterFailedWait<R extends { hash: string }>(
  tx: SentTransaction<R>,
  err: unknown
): Promise<ChunkOutcome & { receipt?: R }> {
  const txHash = tx.hash;
  if (isError(err, "CALL_EXCEPTION")) return { status: "failed", txHash, error: asError(err) };
  try {
    const receipt = await tx.provider?.getTransactionReceipt(txHash);
    if (receipt?.status === 1) return { status: "landed", txHash, receipt: receipt as unknown as R };
    if (receipt?.status === 0) {
      return { status: "failed", txHash, error: new Error("the transaction was mined but reverted") };
    }
  } catch {
    // Fall through: still unresolved.
  }
  return {
    status: "unknown",
    txHash,
    error: new Error(
      `still unconfirmed (${describePlainError(err)}) -- it may yet land. Check ${txHash} before sending it again.`
    ),
  };
}

/**
 * Throws unless every item of a `sendChunks` result landed.
 *
 * For batches that have to complete atomically from the caller's point of
 * view -- reclaiming a test's records before closing it, say. Without it
 * a batch that was refused or reverted would look like a success to any
 * code that just awaited it.
 */
export function assertBatchLanded(result: Pick<BatchSendResult, "itemStatus" | "chunkOutcomes">, what: string): void {
  if (result.itemStatus.every((s) => s === "landed")) return;
  const failed = result.chunkOutcomes.find((o) => o.error !== undefined && o.error !== null);
  throw new Error(`${what} did not go through: ${failed ? describeError(failed.error) : "the network did not confirm it"}`);
}
