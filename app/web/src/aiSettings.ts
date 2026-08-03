// Plaintext localStorage, same as every other piece of client-only state
// this app persists (answer keys, salts, recent session) -- see
// answerKeyStore.ts/recentSession.ts for the identical pattern. The key
// never leaves the browser except in requests the browser itself sends
// directly to Google's API.
const STORAGE_KEY = "decexam:ai-settings";

export function getGeminiApiKey(): string | null {
  return localStorage.getItem(STORAGE_KEY);
}

export function saveGeminiApiKey(key: string): void {
  const trimmed = key.trim();
  if (trimmed) localStorage.setItem(STORAGE_KEY, trimmed);
  else localStorage.removeItem(STORAGE_KEY);
}
