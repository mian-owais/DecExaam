import type { PublicKey } from "@solana/web3.js";

/**
 * The question paper's AES-256-GCM decryption key only ever exists
 * client-side (only its commitment goes on-chain), so like the answer key
 * (see answerKeyStore.ts) it's only known in the browser that ran
 * `initializeTestSession`. Persisted to localStorage (keyed by session
 * PDA) so navigating between pages -- or reloading -- doesn't lose it.
 */
const STORAGE_KEY = "decexam:paper-keys";

function readAll(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function savePaperKey(sessionPda: PublicKey, key: Uint8Array): void {
  const all = readAll();
  all[sessionPda.toBase58()] = toHex(key);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

export function loadPaperKey(sessionPda: PublicKey): Uint8Array | null {
  const hex = readAll()[sessionPda.toBase58()];
  return hex ? fromHex(hex) : null;
}
