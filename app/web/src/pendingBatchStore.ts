import type { PublicKey } from "@solana/web3.js";

/**
 * A registration batch of a few hundred students runs for minutes. If the
 * tab is closed, reloaded, or crashes partway through, the roster being
 * registered previously lived only in React state and was simply lost --
 * leaving the creator to re-upload the CSV with no idea how far it got.
 *
 * This persists the still-unregistered remainder, browser-local, so the
 * page can offer to finish the job. Resuming is safe by construction:
 * `handleRegister` reconciles against the chain via
 * `lookupRegistrationsByRoll` before building any instruction, so anyone
 * who did land is skipped rather than double-registered.
 *
 * (Earlier text here referenced a `cnicStore.ts` holding plaintext IDs
 * and a `lookupRegistrationsByCnic`; neither exists -- registration is
 * keyed on the roll number now.)
 */
const STORAGE_KEY = "decexam:pending-registrations";

export type PendingEntry = { name: string; roll: string };
export type PendingBatch = { startedAt: number; entries: PendingEntry[] };

type Stored = Record<string, PendingBatch>; // sessionPda -> batch

function readAll(): Stored {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function writeAll(all: Stored): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Storage can be unavailable (private window, quota). Losing the resume
    // hint is a downgrade, not a failure -- never let it break registration.
  }
}

export function savePendingBatch(sessionPda: PublicKey, entries: PendingEntry[]): void {
  if (entries.length === 0) return clearPendingBatch(sessionPda);
  const all = readAll();
  // Preserve the original start time across mid-batch updates, so the
  // resume prompt can say how long ago the work actually began.
  const startedAt = all[sessionPda.toBase58()]?.startedAt ?? Date.now();
  all[sessionPda.toBase58()] = { startedAt, entries };
  writeAll(all);
}

export function loadPendingBatch(sessionPda: PublicKey): PendingBatch | null {
  const batch = readAll()[sessionPda.toBase58()];
  return batch && batch.entries?.length > 0 ? batch : null;
}

export function clearPendingBatch(sessionPda: PublicKey): void {
  const all = readAll();
  delete all[sessionPda.toBase58()];
  writeAll(all);
}
