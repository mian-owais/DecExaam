
/**
 * The question paper's AES-256-GCM decryption key only ever exists
 * client-side (only its commitment goes on-chain), so like the answer key
 * (see answerKeyStore.ts) it's only known in the browser that ran
 * `initializeTestSession`. Persisted to localStorage (keyed by session
 * PDA) so navigating between pages -- or reloading -- doesn't lose it.
 */
const STORAGE_KEY = "decexam:paper-keys";

/**
 * Entries are keyed by the test's session id in lowercase, so a link
 * written in mixed case finds the same entry as the route parameter.
 */
const keyOf = (sessionId: string) => sessionId.toLowerCase();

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

export function savePaperKey(sessionId: string, key: Uint8Array): void {
  const all = readAll();
  all[keyOf(sessionId)] = toHex(key);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

export function loadPaperKey(sessionId: string): Uint8Array | null {
  const hex = readAll()[keyOf(sessionId)];
  return hex ? fromHex(hex) : null;
}
