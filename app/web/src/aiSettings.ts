import type { AiCredentials, ProviderId } from "./ai/types";

// Plaintext localStorage, same as every other piece of client-only state
// this app persists (answer keys, salts, recent session) -- see
// answerKeyStore.ts/recentSession.ts for the identical pattern. Keys
// never leave the browser except in requests the browser itself sends
// directly to the provider.
//
// SECURITY: these values are credentials. Nothing may log or render them.
const STORAGE_KEY = "decexam:ai-settings";

const EMPTY: AiCredentials = { v: 2 };

/**
 * v1 stored a bare Gemini key string at this same key -- the whole value
 * *was* the key, with no JSON envelope. Creators who used the feature
 * before multi-provider still have one, so a read has to recognise it and
 * carry it forward rather than dropping them back to "paste a key".
 *
 * The check is deliberately "did this parse to an *object*" and not
 * merely "did JSON.parse succeed": an all-digit key parses fine as a
 * number, and treating that as v2 would silently discard it.
 */
/** Pure and total -- never throws, whatever is in storage. Exported for tests. */
export function parseAiCredentials(raw: string | null): AiCredentials {
  if (!raw) return { ...EMPTY };
  const trimmed = raw.trim();
  if (!trimmed) return { ...EMPTY };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { v: 2, gemini: raw }; // pre-v2: the raw value is the Gemini key
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { v: 2, gemini: raw };
  }

  const obj = parsed as Partial<AiCredentials>;
  const creds: AiCredentials = { v: 2 };
  if (typeof obj.gemini === "string" && obj.gemini) creds.gemini = obj.gemini;
  if (typeof obj.openrouter === "string" && obj.openrouter) creds.openrouter = obj.openrouter;
  if (obj.preferred === "gemini" || obj.preferred === "openrouter") creds.preferred = obj.preferred;
  return creds;
}

export function loadAiCredentials(): AiCredentials {
  try {
    return parseAiCredentials(localStorage.getItem(STORAGE_KEY));
  } catch {
    return { ...EMPTY };
  }
}

/** try/catch because storage throws outright in some private-browsing modes. */
export function saveAiCredentials(creds: AiCredentials): void {
  const hasAnything = !!(creds.gemini || creds.openrouter || creds.preferred);
  try {
    if (hasAnything) localStorage.setItem(STORAGE_KEY, JSON.stringify(creds));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable -- the session still works, it just won't persist */
  }
}

/** Trimmed; an empty value clears that provider's slot rather than storing "". */
export function setProviderKey(provider: ProviderId, key: string): AiCredentials {
  const creds = loadAiCredentials();
  const trimmed = key.trim();
  if (trimmed) creds[provider] = trimmed;
  else delete creds[provider];
  saveAiCredentials(creds);
  return creds;
}

export function clearProviderKey(provider: ProviderId): AiCredentials {
  return setProviderKey(provider, "");
}

export function setPreferredProvider(provider: ProviderId): AiCredentials {
  const creds = loadAiCredentials();
  creds.preferred = provider;
  saveAiCredentials(creds);
  return creds;
}
