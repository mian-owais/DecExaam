import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { makeError } from "ethers";
import { assertBatchLanded, sendChunks, sendTx, type BatchProgress, type SentTransaction } from "./txDriver";

type Receipt = { hash: string; status: number };

/** How one chunk's transaction should behave. */
type Fate =
  | "land"
  /** The wallet refuses, or gas estimation reverts: nothing is broadcast. */
  | "refuse"
  /** Broadcast, mined, reverted. */
  | "revert"
  /** Broadcast, then waiting fails and the node has no receipt. */
  | "vanish"
  /** Broadcast, waiting fails, but the node does have a successful receipt. */
  | "late"
  /** Broadcast, waiting fails, and the node has a reverted receipt. */
  | "late-revert";

function sender(fates: Fate[]) {
  const sentParts: number[][] = [];
  const send = async (part: number[], chunkIndex: number): Promise<SentTransaction<Receipt>> => {
    const fate = fates[chunkIndex] ?? "land";
    if (fate === "refuse") throw makeError("user rejected action", "ACTION_REJECTED", { action: "sendTransaction", reason: "rejected" });
    sentParts.push(part);
    const hash = `0x${chunkIndex.toString(16).padStart(64, "0")}`;
    return {
      hash,
      wait: async () => {
        if (fate === "land") return { hash, status: 1 };
        if (fate === "revert") throw makeError("execution reverted", "CALL_EXCEPTION", {
          action: "sendTransaction", data: null, reason: null, transaction: { to: null, data: "0x" }, invocation: null, revert: null,
        });
        throw new Error("timeout");
      },
      provider: {
        getTransactionReceipt: async () =>
          fate === "late" ? { hash, status: 1 } : fate === "late-revert" ? { hash, status: 0 } : null,
      },
    };
  };
  return { send, sentParts };
}

const items = (n: number) => Array.from({ length: n }, (_, i) => i);

test("items are split into chunks in order, and every one lands", async () => {
  const { send, sentParts } = sender([]);
  const result = await sendChunks(items(7), 3, send);
  assert.deepEqual(sentParts, [[0, 1, 2], [3, 4, 5], [6]]);
  assert.equal(result.chunkCount, 3);
  assert.deepEqual(result.itemStatus, Array(7).fill("landed"));
  assert.equal(result.txHashes.length, 3);
  assert.equal(result.txHashForItem[6], result.txHashes[2]);
  assert.doesNotThrow(() => assertBatchLanded(result, "registering"));
});

test("an empty batch sends nothing and is trivially complete", async () => {
  const { send, sentParts } = sender([]);
  const result = await sendChunks([], 5, send);
  assert.equal(sentParts.length, 0);
  assert.equal(result.chunkCount, 0);
  assert.doesNotThrow(() => assertBatchLanded(result, "nothing"));
});

test("a refused chunk stops the batch: later chunks are never sent", async () => {
  const { send, sentParts } = sender(["land", "refuse", "land"]);
  const result = await sendChunks(items(6), 2, send);
  assert.deepEqual(sentParts, [[0, 1]], "a third wallet prompt after a refusal is the bug this prevents");
  assert.deepEqual(result.itemStatus, ["landed", "landed", "failed", "failed", "failed", "failed"]);
  assert.deepEqual(result.txHashForItem.slice(2), [null, null, null, null], "nothing was broadcast for them");
  assert.throws(() => assertBatchLanded(result, "registering the class"), /registering the class did not go through.*rejected/);
});

test("a reverted chunk is failed, with its hash, and stops the batch", async () => {
  const { send, sentParts } = sender(["revert", "land"]);
  const result = await sendChunks(items(4), 2, send);
  assert.equal(sentParts.length, 1);
  assert.equal(result.chunkOutcomes[0].status, "failed");
  assert.ok(result.chunkOutcomes[0].txHash, "it was broadcast, so it has a hash to look up");
  assert.equal(result.chunkOutcomes[1].txHash, null);
});

test("a broadcast transaction that cannot be confirmed is unknown, never failed", async () => {
  const { send } = sender(["vanish"]);
  const result = await sendChunks(items(2), 2, send);
  assert.deepEqual(result.itemStatus, ["unknown", "unknown"]);
  assert.match(result.chunkOutcomes[0].error?.message ?? "", /may yet land/);
  assert.throws(() => assertBatchLanded(result, "scoring"));
});

test("a transaction that landed while we were not looking is found by asking again", async () => {
  const { send, sentParts } = sender(["late", "land"]);
  const result = await sendChunks(items(4), 2, send);
  assert.deepEqual(result.itemStatus, Array(4).fill("landed"));
  assert.equal(sentParts.length, 2, "and the batch carries on");
});

test("a receipt that says reverted settles it as failed", async () => {
  const { send } = sender(["late-revert"]);
  const result = await sendChunks(items(1), 1, send);
  assert.equal(result.chunkOutcomes[0].status, "failed");
});

test("progress counts are consistent at every step, whatever happens", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 25 }),
      fc.integer({ min: 1, max: 6 }),
      fc.array(fc.constantFrom<Fate>("land", "land", "land", "refuse", "revert", "vanish", "late"), { maxLength: 25 }),
      async (n, chunkSize, fates) => {
        const { send } = sender(fates);
        const seen: BatchProgress[] = [];
        const result = await sendChunks(items(n), chunkSize, send, { onProgress: (p) => seen.push({ ...p }) });

        const totalChunks = Math.ceil(n / chunkSize);
        assert.equal(result.chunkCount, totalChunks);
        assert.equal(result.itemStatus.length, n, "every item has a fate");
        assert.equal(result.txHashForItem.length, n);

        let previous: BatchProgress | null = null;
        for (const p of seen) {
          assert.equal(p.totalChunks, totalChunks);
          assert.equal(p.totalItems, n);
          assert.ok(p.landed + p.failed <= totalChunks);
          assert.ok(p.sent <= totalChunks);
          assert.ok(p.landedItems <= n);
          if (previous) {
            assert.ok(p.sent >= previous.sent, "sent never goes backwards");
            assert.ok(p.landed >= previous.landed, "landed never goes backwards");
            assert.ok(p.landedItems >= previous.landedItems);
          }
          previous = p;
        }
        const last = seen[seen.length - 1];
        assert.equal(last.phase, "done");
        assert.equal(last.landed + last.failed, totalChunks, "by the end every chunk is accounted for");
        assert.equal(last.landedItems, result.itemStatus.filter((s) => s === "landed").length);

        // Nothing lands after something did not.
        const firstBad = result.chunkOutcomes.findIndex((o) => o.status !== "landed");
        if (firstBad !== -1) {
          assert.ok(result.chunkOutcomes.slice(firstBad + 1).every((o) => o.status === "failed" && o.txHash === null));
        }
      }
    )
  );
});

test("signing is announced before the wallet is asked, once per transaction", async () => {
  const phases: string[] = [];
  const { send } = sender([]);
  await sendChunks(items(4), 2, async (part, i) => {
    phases.push(`send:${i}`);
    return send(part, i);
  }, { onProgress: (p) => phases.push(`${p.phase}:${p.sent}`) });
  assert.deepEqual(phases, [
    "signing:0", "send:0", "confirming:1", "confirming:1",
    "signing:1", "send:1", "confirming:2", "confirming:2",
    "done:2",
  ]);
});

test("each hash is reported as soon as its transaction is broadcast", async () => {
  const hashes: [string, number][] = [];
  const { send } = sender([]);
  const result = await sendChunks(items(3), 1, send, { onHash: (h, i) => hashes.push([h, i]) });
  assert.deepEqual(hashes.map(([h]) => h), result.txHashes);
  assert.deepEqual(hashes.map(([, i]) => i), [0, 1, 2]);
});

test("a chunk size below one is a programming error, not an infinite loop", async () => {
  await assert.rejects(() => sendChunks(items(3), 0, sender([]).send), /chunk size/);
});

test("sendTx resolves to the receipt, and throws what went wrong", async () => {
  const ok = sender(["land"]);
  const receipt = await sendTx(() => ok.send([0], 0));
  assert.equal(receipt.status, 1);

  await assert.rejects(() => sendTx(() => sender(["refuse"]).send([0], 0)), /rejected/);
  await assert.rejects(() => sendTx(() => sender(["revert"]).send([0], 0)), /reverted/);
  await assert.rejects(() => sendTx(() => sender(["vanish"]).send([0], 0)), /may yet land/);
});

test("sendTx reports signing, then confirming, then done", async () => {
  const phases: string[] = [];
  let hash = "";
  await sendTx(() => sender(["land"]).send([0], 0), { onProgress: (p) => phases.push(p.phase), onHash: (h) => (hash = h) });
  assert.deepEqual(phases, ["signing", "confirming", "confirming", "done"]);
  assert.match(hash, /^0x[0-9a-f]{64}$/);
});
