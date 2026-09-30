import { buildResponseSchema } from "./schema";
import { AiProviderError, kindForStatus, type AiProvider } from "./types";

/**
 * Google's Interactions API (GA as of mid-2026, superseding the older
 * generateContent endpoint) -- a single request/response call, no
 * conversation state to manage for this use case. Model name is a single
 * constant since Gemini's flash-tier model names change periodically;
 * bump this one line if it's retired.
 */
const MODEL = "gemini-3.6-flash";
const API_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

/**
 * Interactions API responses carry model output inside a `steps` array
 * (each step has a `type` and a `content` array of typed parts) rather
 * than a flat `output_text`-style field -- that convenience field is only
 * added by Google's own SDKs, which this app deliberately doesn't depend
 * on (plain `fetch`, no new dependency). Walks the response defensively
 * since this is a very new API surface: falls back through a couple of
 * plausible shapes before giving up, rather than assuming one exact path.
 */
function extractResponseText(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const obj = body as Record<string, unknown>;

  if (typeof obj.output_text === "string") return obj.output_text;

  const steps = obj.steps;
  if (Array.isArray(steps)) {
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i] as Record<string, unknown> | undefined;
      if (!step || step.type !== "model_output") continue;
      const content = step.content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        const p = part as Record<string, unknown>;
        if (p && p.type === "text" && typeof p.text === "string") return p.text;
      }
    }
  }

  return null;
}

/**
 * The creator's own key, pasted into the panel and sent from their
 * browser straight to Google -- DecExam never holds it.
 *
 * Gemini reads an attached PDF's actual content (text, tables, even
 * diagrams) rather than us extracting text client-side, so no PDF-parsing
 * library is needed. See
 * https://ai.google.dev/gemini-api/docs/interactions/file-input-methods
 */
export const geminiProvider: AiProvider = {
  id: "gemini",
  label: "Google Gemini",
  supportsPdf: true,

  isConfigured: (creds) => !!creds.gemini?.trim(),

  async generate(req, creds, opts = {}) {
    const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    const apiKey = creds.gemini?.trim();
    if (!apiKey) throw new AiProviderError("no Gemini API key saved", "auth", "gemini");

    const input = req.pdfBase64
      ? [
          { type: "text", text: req.promptText },
          { type: "document", data: req.pdfBase64, mime_type: "application/pdf" },
        ]
      : req.promptText;

    let res: Response;
    try {
      res = await fetchImpl(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        signal: opts.signal,
        body: JSON.stringify({
          model: MODEL,
          input,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: buildResponseSchema({ strict: false }),
          },
        }),
      });
    } catch (err) {
      throw new AiProviderError(
        `couldn't reach Gemini (${err instanceof Error ? err.message : String(err)})`,
        "network",
        "gemini"
      );
    }

    if (!res.ok) {
      let message = res.statusText;
      try {
        const errBody = await res.json();
        if (errBody?.error?.message) message = errBody.error.message;
      } catch {
        // body wasn't JSON -- fall back to statusText already set above
      }
      const kind = kindForStatus(res.status);
      if (kind === "rate-limit") {
        throw new AiProviderError("Gemini rate limited the request", kind, "gemini", res.status);
      }
      throw new AiProviderError(`Gemini request failed: ${message}`, kind, "gemini", res.status);
    }

    const body = await res.json().catch(() => null);
    const text = extractResponseText(body);
    if (!text) {
      throw new AiProviderError("Gemini's reply didn't include any generated content", "bad-response", "gemini");
    }
    return text;
  },
};
