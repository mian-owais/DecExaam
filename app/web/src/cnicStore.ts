import type { PublicKey } from "@solana/web3.js";

/**
 * The plaintext CNIC (or equivalent government ID) is never sent on-chain
 * -- only sha256(normalized ID) is (see `hashCnic` in rollNumber.ts and
 * `CnicMarker` in state.rs). The plaintext exists only here, in the
 * registering browser's own localStorage, for the teacher's own physical
 * ID check at exam time. A different browser/device has no way to recover
 * it -- by design, same as the answer key in answerKeyStore.ts.
 */
const STORAGE_KEY = "decexam:cnics";

type Stored = Record<string, Record<number, string>>; // sessionPda -> rollNumber -> cnic

function readAll(): Stored {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

export function saveCnic(sessionPda: PublicKey, rollNumber: number, cnic: string): void {
  const all = readAll();
  const key = sessionPda.toBase58();
  all[key] = { ...all[key], [rollNumber]: cnic };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

export function loadCnic(sessionPda: PublicKey, rollNumber: number): string | null {
  return readAll()[sessionPda.toBase58()]?.[rollNumber] ?? null;
}

export function loadAllCnics(sessionPda: PublicKey): Record<number, string> {
  return readAll()[sessionPda.toBase58()] ?? {};
}
