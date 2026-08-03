import type { Draft } from "./components/QuestionEditor";

/**
 * Google's Interactions API (GA as of mid-2026, superseding the older
 * generateContent endpoint) -- a single request/response call, no
 * conversation state to manage for this use case. Model name is a single
 * constant since Gemini's flash-tier model names change periodically;
 * bump this one line if it's retired.
 */
const MODEL = "gemini-3.6-flash";
const API_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

export type Difficulty = "easy" | "medium" | "hard";

export type GenerateMcqParams = {
  apiKey: string;
  topic: string;
  difficulty: Difficulty;
  count: number;
};

export type GenerateMcqResult = {
  drafts: Draft[];
  requested: number;
};

type RawGenerated = {
  prompt?: unknown;
  options?: unknown;
  correctOptionIndex?: unknown;
};

// The schema Gemini's structured-output feature enforces on its own reply
// -- JSON Schema, lowercase type names (this is *not* the same casing as
// the older generateContent API's proto-based responseSchema). Wrapped in
// a top-level object (not a bare array) since that's the more reliably
// supported shape for structured output across providers.
const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          prompt: { type: "string" },
          options: { type: "array", items: { type: "string" } },
          correctOptionIndex: { type: "integer" },
        },
        required: ["prompt", "options", "correctOptionIndex"],
      },
    },
  },
  required: ["questions"],
};

function buildPrompt(topic: string, difficulty: Difficulty, count: number): string {
  return (
    `Generate ${count} multiple-choice quiz questions about "${topic}" at ${difficulty} difficulty. ` +
    `Each question must have exactly 4 short, distinct answer options and exactly one correct option. ` +
    `Keep prompts and options concise. Return only the structured data requested.`
  );
}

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

function validateItem(raw: RawGenerated): { prompt: string; options: string[]; correctOptionIndex: number } | null {
  if (typeof raw.prompt !== "string") return null;
  const prompt = raw.prompt.trim();
  if (!prompt) return null;

  if (!Array.isArray(raw.options)) return null;
  const options = raw.options.filter((o): o is string => typeof o === "string").map((o) => o.trim()).filter(Boolean);
  if (options.length < 2 || options.length > 6) return null;

  if (typeof raw.correctOptionIndex !== "number") return null;
  const correctOptionIndex = Math.trunc(raw.correctOptionIndex);
  if (correctOptionIndex < 0 || correctOptionIndex >= options.length) return null;

  return { prompt, options, correctOptionIndex };
}

/** Requests `count` MCQ questions in a single call (never one call per question -- stays well inside free-tier rate limits). Invalid items are dropped, not coerced -- a silently-wrong answer key is worse than one fewer question. */
export async function generateMcqDrafts({ apiKey, topic, difficulty, count }: GenerateMcqParams): Promise<GenerateMcqResult> {
  const res = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      model: MODEL,
      input: buildPrompt(topic, difficulty, count),
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: RESPONSE_SCHEMA,
      },
    }),
  });

  if (!res.ok) {
    let message = res.statusText;
    try {
      const errBody = await res.json();
      if (errBody?.error?.message) message = errBody.error.message;
    } catch {
      // body wasn't JSON -- fall back to statusText already set above
    }
    if (res.status === 429) throw new Error("rate limited by the AI provider -- wait a moment and try again");
    throw new Error(`AI request failed: ${message}`);
  }

  const body = await res.json();
  const text = extractResponseText(body);
  if (!text) throw new Error("AI response didn't include any generated content");

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("AI response wasn't valid JSON");
  }

  const questions = (parsed as { questions?: unknown })?.questions;
  if (!Array.isArray(questions)) throw new Error("AI response was missing a questions array");

  const drafts: Draft[] = [];
  for (const item of questions as RawGenerated[]) {
    const valid = validateItem(item);
    if (!valid) continue;
    drafts.push({
      question: { type: "mcq", prompt: valid.prompt, options: valid.options },
      answerKey: { type: "mcq", correctOptionIndex: valid.correctOptionIndex },
    });
  }

  return { drafts, requested: count };
}
