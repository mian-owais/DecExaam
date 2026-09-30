/**
 * The contract every AI provider implements. Generation used to be one
 * hardcoded Gemini call; it is now a chain, so the parts that differ per
 * provider (endpoint, auth, body shape, how the reply is unwrapped) live
 * behind this interface and everything else -- prompt building, schema,
 * validation, answer-position rebalancing -- stays shared.
 */

export type ProviderId = "openrouter" | "gemini";

/**
 * Stored credentials for every provider at once, so switching providers
 * doesn't discard the other one's key. `v` is a schema marker: v1 was a
 * bare Gemini key string at the same localStorage key, and `aiSettings`
 * migrates it on read.
 */
export type AiCredentials = {
  v: 2;
  /** Which provider the creator picked last; the chain starts here. */
  preferred?: ProviderId;
  /** Pasted by the creator (BYOK). */
  gemini?: string;
  /** Issued by OpenRouter's OAuth flow, not typed by hand. */
  openrouter?: string;
};

export type GenerateRequest = {
  /** Already-built prompt text -- providers must not rewrite it. */
  promptText: string;
  /** Base64 of the creator's PDF, when one was attached. */
  pdfBase64: string | null;
  pdfFilename: string | null;
};

export type ProviderCallOptions = {
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: typeof globalThis.fetch;
  signal?: AbortSignal;
};

export type AiProvider = {
  id: ProviderId;
  /** Shown in the provider picker and in "generated with X" messages. */
  label: string;
  supportsPdf: boolean;
  isConfigured(creds: AiCredentials): boolean;
  /**
   * Returns the raw JSON *text* the model produced -- not parsed, not
   * validated. Parsing is shared, so a provider's only job is to get the
   * string back. Throws `AiProviderError` so the chain can decide whether
   * falling back is safe.
   */
  generate(req: GenerateRequest, creds: AiCredentials, opts?: ProviderCallOptions): Promise<string>;
};

/**
 * Why a provider call failed, in the only terms the fallback chain cares
 * about: did this fail *before* the model generated anything?
 *
 * An LLM call is not idempotent and spends quota, so "retry on 5xx" --
 * correct for `rpcFailover.ts`, where a Solana transaction is idempotent
 * by signature -- would be wrong here. Only the kinds that mean the
 * request was rejected upstream are safe to re-issue elsewhere.
 *
 * - `auth`         401/403; the key was rejected, nothing ran.
 * - `rate-limit`   429; rejected upstream.
 * - `unavailable`  404 (a free model rotated out), 502/503.
 * - `network`      fetch threw or timed out; no usable result either way.
 * - `bad-response` HTTP 200 but the body wasn't usable. The model *did*
 *                  run and quota is already spent; re-asking elsewhere
 *                  pays twice for a failure that usually repeats.
 * - `fatal`        400 and friends -- our own malformed request.
 */
export type AiFailureKind = "auth" | "rate-limit" | "unavailable" | "network" | "bad-response" | "fatal";

/** Kinds where the request never reached generation, so another provider can safely try. */
const RECOVERABLE: ReadonlySet<AiFailureKind> = new Set<AiFailureKind>([
  "auth",
  "rate-limit",
  "unavailable",
  "network",
]);

export function canFallBackAfter(kind: AiFailureKind): boolean {
  return RECOVERABLE.has(kind);
}

/**
 * Extends Error (rather than wrapping one) so `describeError` keeps
 * working on it unchanged -- same reasoning as `PartialBatchFailureError`
 * in solana.ts.
 */
export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly kind: AiFailureKind,
    readonly provider: ProviderId,
    readonly status?: number
  ) {
    super(message);
    this.name = "AiProviderError";
  }
}

/** Maps an HTTP status onto a failure kind. Shared so providers classify alike. */
export function kindForStatus(status: number): AiFailureKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate-limit";
  if (status === 404 || status === 502 || status === 503 || status === 504) return "unavailable";
  return "fatal";
}
