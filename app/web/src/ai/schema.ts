/**
 * The one description of what a generated question looks like, shared by
 * every provider.
 *
 * This used to be a single `RESPONSE_SCHEMA` const in aiQuestionGen.ts,
 * with the envelope key `"questions"` written out again by hand at the
 * parse site -- two places to keep in step. Now the key is exported and
 * both ends reference it.
 */

/** The top-level wrapper key. Referenced by the schema *and* the parser. */
export const QUESTIONS_KEY = "questions";

/**
 * Every field is `required`, not just the two every type needs -- JSON
 * Schema can't conditionally require a field only when e.g. `type ===
 * "mcq"` without a real discriminated union (`oneOf` keyed on "type"),
 * and structured-output support for that varies unevenly across
 * providers. Marking only "type"/"prompt" as required left the model free
 * to skip the fields each type actually needs, and it did exactly that
 * often enough that most items failed validation and got silently
 * dropped -- "asked for 5, got 1 or 2" was that, not flakiness. Forcing
 * every field to be present (even as an empty array/placeholder value on
 * types that don't use it -- validation only reads the fields relevant to
 * an item's own declared type, so harmless noise on the rest) actually
 * gets the schema enforced instead of just suggested.
 *
 * Wrapped in a top-level object rather than a bare array: that is the
 * more reliably supported shape for structured output across providers.
 *
 * Lowercase JSON Schema type names -- this is *not* the proto-based
 * casing the older Gemini `generateContent` API's `responseSchema` used.
 */
function baseSchema(): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      [QUESTIONS_KEY]: {
        type: "array",
        items: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["mcq"] },
            prompt: { type: "string" },
            options: { type: "array", items: { type: "string" } },
            correctOptionIndex: { type: "integer" },
          },
          required: ["type", "prompt", "options", "correctOptionIndex"],
        },
      },
    },
    required: [QUESTIONS_KEY],
  };
}

/**
 * OpenRouter's `strict: true` json_schema mode rejects any object schema
 * that doesn't pin `additionalProperties: false`; Gemini's structured
 * output doesn't want it. Same logical schema, two renderings, so neither
 * provider needs its own copy of the field list.
 */
function withNoAdditionalProperties(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withNoAdditionalProperties);
  if (!node || typeof node !== "object") return node;

  const obj = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    out[key] = withNoAdditionalProperties(value);
  }
  if (out.type === "object") out.additionalProperties = false;
  return out;
}

export function buildResponseSchema({ strict }: { strict: boolean }): Record<string, unknown> {
  const schema = baseSchema();
  return strict ? (withNoAdditionalProperties(schema) as Record<string, unknown>) : schema;
}
