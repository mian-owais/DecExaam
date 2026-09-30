import { buildResponseSchema } from "./schema";
import { AiProviderError, kindForStatus, type AiProvider } from "./types";

const API_URL = "https://openrouter.ai/api/v1/chat/completions";

/**
 * Free models rotate out of OpenRouter's catalogue without notice, so
 * pinning one model ID guarantees an eventual 404. Instead we send an
 * ordered list and let OpenRouter fall through it *within a single
 * request* -- no extra round trip, no client-side retry, and no quota
 * burned on a model that no longer exists.
 *
 * These are not an arbitrary pick of the free tier. Generation depends on
 * structured output to enforce the question schema, and at the time of
 * writing only three `:free` models advertise both `structured_outputs`
 * and `response_format` in OpenRouter's own model metadata. The rest
 * would ignore the schema and return prose, which validation would then
 * drop wholesale ("asked for 5, got 0"). Ordered strongest first; the
 * 2.6B model is a last resort that is still better than failing.
 *
 * To refresh this list:
 *   curl -s https://openrouter.ai/api/v1/models \
 *     | jq -r '.data[] | select(.id | endswith(":free"))
 *              | select((.supported_parameters // []) | contains(["structured_outputs","response_format"]))
 *              | .id'
 */
const FREE_MODELS = [
  "dots-studio/dots-3-note-preview:free",
  "nvidia/nemotron-3-super-120b-a12b:free",
  "liquid/lfm-2.5-2.6b:free",
] as const;

/**
 * Attribution headers. Optional, and the request works without them, but
 * they are how OpenRouter credits traffic to an app.
 */
function attributionHeaders(): Record<string, string> {
  if (typeof window === "undefined") return {};
  return { "HTTP-Referer": window.location.origin, "X-Title": "DecExam" };
}

/**
 * Reads the assistant text out of an OpenAI-shaped completion. Kept
 * defensive rather than indexing straight into choices[0]: a provider in
 * the fallback chain can return a well-formed envelope with an empty or
 * refusal-only message.
 */
function extractResponseText(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const choices = (body as { choices?: unknown }).choices;
  if (!Array.isArray(choices)) return null;

  for (const choice of choices) {
    const content = (choice as { message?: { content?: unknown } })?.message?.content;
    if (typeof content === "string" && content.trim()) return content;
  }
  return null;
}

/**
 * Signed in via OAuth PKCE (see pkce.ts) rather than a pasted key -- the
 * creator clicks Connect, approves on OpenRouter, and the key arrives
 * here. It is user-scoped and revocable from their OpenRouter account.
 *
 * PRIVACY: free models may be routed to providers that train on prompts.
 * The panel warns about this and links to OpenRouter's opt-out; it is a
 * real consideration for live exam material.
 */
export const openRouterProvider: AiProvider = {
  id: "openrouter",
  label: "OpenRouter",
  supportsPdf: true,

  isConfigured: (creds) => !!creds.openrouter?.trim(),

  async generate(req, creds, opts = {}) {
    const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    const apiKey = creds.openrouter?.trim();
    if (!apiKey) throw new AiProviderError("not signed in to OpenRouter", "auth", "openrouter");

    const content: unknown[] = [{ type: "text", text: req.promptText }];
    if (req.pdfBase64) {
      content.push({
        type: "file",
        file: {
          filename: req.pdfFilename ?? "document.pdf",
          file_data: `data:application/pdf;base64,${req.pdfBase64}`,
        },
      });
    }

    const body: Record<string, unknown> = {
      // `model` is the first choice; `models` is the in-request fallback
      // chain OpenRouter walks if it is unavailable.
      model: FREE_MODELS[0],
      models: [...FREE_MODELS],
      messages: [{ role: "user", content }],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "generated_questions",
          strict: true,
          schema: buildResponseSchema({ strict: true }),
        },
      },
    };

    if (req.pdfBase64) {
      // `pdf-text` extracts the text layer and is free. It cannot read a
      // scanned/image-only PDF -- the paid `mistral-ocr` engine is what
      // handles those, and we deliberately don't reach for it.
      body.plugins = [{ id: "file-parser", pdf: { engine: "pdf-text" } }];
    }

    let res: Response;
    try {
      res = await fetchImpl(API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          ...attributionHeaders(),
        },
        signal: opts.signal,
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw new AiProviderError(
        `couldn't reach OpenRouter (${err instanceof Error ? err.message : String(err)})`,
        "network",
        "openrouter"
      );
    }

    if (!res.ok) {
      let message = res.statusText;
      try {
        const errBody = await res.json();
        if (errBody?.error?.message) message = errBody.error.message;
      } catch {
        // body wasn't JSON -- statusText already set above
      }
      const kind = kindForStatus(res.status);
      if (kind === "rate-limit") {
        throw new AiProviderError(
          "OpenRouter's free-tier limit was hit (20/min, 50/day)",
          kind,
          "openrouter",
          res.status
        );
      }
      throw new AiProviderError(`OpenRouter request failed: ${message}`, kind, "openrouter", res.status);
    }

    const parsedBody = await res.json().catch(() => null);

    // A 200 can still carry a provider-level error in the body -- that is
    // OpenRouter's documented shape for an upstream failure.
    const embedded = (parsedBody as { error?: { message?: string; code?: number } } | null)?.error;
    if (embedded) {
      const status = typeof embedded.code === "number" ? embedded.code : undefined;
      throw new AiProviderError(
        `OpenRouter request failed: ${embedded.message ?? "unknown error"}`,
        status ? kindForStatus(status) : "unavailable",
        "openrouter",
        status
      );
    }

    const text = extractResponseText(parsedBody);
    if (!text) {
      throw new AiProviderError(
        "OpenRouter's reply didn't include any generated content",
        "bad-response",
        "openrouter"
      );
    }
    return text;
  },
};
