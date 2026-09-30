import type { Draft } from "./components/QuestionEditor";
import { geminiProvider } from "./ai/gemini";
import { openRouterProvider } from "./ai/openrouter";
import { QUESTIONS_KEY } from "./ai/schema";
import {
  AiProviderError,
  canFallBackAfter,
  type AiCredentials,
  type AiProvider,
  type ProviderId,
} from "./ai/types";

/**
 * Orchestrates generation across providers. Everything provider-specific
 * (endpoint, auth, body shape, unwrapping the reply) lives in `ai/`; this
 * module owns the parts that must not vary between them -- the prompt,
 * the schema contract, validation, and answer-position rebalancing.
 */

/**
 * Providers cap inline document data well above this, but a free-tier key
 * plus a browser `fetch` both get uncomfortable long before that limit
 * (slow upload, more to go wrong). Capped well under any provider's own
 * ceiling for a snappier, more reliable generate step.
 */
export const MAX_PDF_BYTES = 15 * 1024 * 1024;

export type Difficulty = "easy" | "medium" | "hard";

/** Ordered by preference when nothing is stored: OAuth beats pasting a key. */
const PROVIDERS: AiProvider[] = [openRouterProvider, geminiProvider];

export function providerById(id: ProviderId): AiProvider {
  const found = PROVIDERS.find((p) => p.id === id);
  if (!found) throw new Error(`unknown AI provider: ${id}`);
  return found;
}

export function allProviders(): readonly AiProvider[] {
  return PROVIDERS;
}

/**
 * A provider that just rate-limited us goes to the back of the chain for
 * a while rather than being tried first on every attempt. Same shape as
 * rpcFailover.ts's cooldown: in-memory only, and the provider recovers
 * automatically once the window passes -- nothing to reset by hand.
 */
const COOLDOWN_MS = 60_000;
const cooldowns = new Map<ProviderId, number>();

/** Exported for tests; generation itself never needs to clear this. */
export function resetProviderCooldowns(): void {
  cooldowns.clear();
}

function isCoolingDown(id: ProviderId, now: number): boolean {
  const until = cooldowns.get(id);
  return typeof until === "number" && until > now;
}

export type GenerateQuestionsParams = {
  creds: AiCredentials;
  topic: string;
  difficulty: Difficulty;
  count: number;
  /** Optional -- when provided, questions are grounded in this document's actual content instead of (or in addition to) `topic`. */
  pdfFile?: File | null;
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: typeof globalThis.fetch;
  signal?: AbortSignal;
  /** Injectable for tests; defaults to Date.now. */
  now?: () => number;
};

export type GenerateQuestionsResult = {
  drafts: Draft[];
  requested: number;
  /** Which provider actually answered -- the panel reports this. */
  usedProvider: ProviderId;
  /** Set when an earlier provider in the chain failed and was skipped. */
  fellBackFrom?: ProviderId;
};

// Every field from every question type, all optional except the two every
// type needs ("type", "prompt") -- interpreted per-type in validateItem()
// below. A flat shape like this (rather than a JSON Schema oneOf keyed on
// "type") is deliberate: conditional/union schemas are unevenly supported
// across structured-output implementations, and a flat object with
// optional fields is the one shape every provider reliably honors.
type RawGenerated = {
  type?: unknown;
  prompt?: unknown;
  options?: unknown;
  correctOptionIndex?: unknown;
};

/**
 * Generation is multiple-choice only, by product decision.
 *
 * `trueFalse` still exists as a question type and creators add them by
 * hand in the editor -- this is about what the model is allowed to
 * produce, not what the app supports. A true/false item is a coin flip
 * worth 50% to a guesser, and a model asked for a "mix" reliably pads the
 * quota with trivially-true statements rather than discriminating ones.
 * An MCQ the creator can weaken into a true/false by hand is a better
 * starting draft than a true/false they have to rewrite.
 *
 * The schema enum enforces this; the prompt below only restates it.
 * Both matter: the enum is what makes a stray type impossible rather than
 * merely discouraged, and `validateItem` drops anything that slips past.
 */
function buildPrompt(topic: string, difficulty: Difficulty, count: number, hasPdf: boolean): string {
  const source = hasPdf
    ? topic.trim()
      ? `the attached PDF document, focusing on "${topic.trim()}"`
      : "the attached PDF document"
    : `"${topic}"`;
  const grounding = hasPdf
    ? "Base every question strictly on content actually present in the attached document -- don't invent facts it doesn't contain. "
    : "";
  return (
    `Generate exactly ${count} multiple-choice quiz questions based on ${source} at ${difficulty} difficulty. ` +
    grounding +
    `Every item needs:\n` +
    `- "type": the exact string "mcq".\n` +
    `- "prompt": the question itself.\n` +
    `- "options": exactly 4 short, distinct answer strings.\n` +
    `- "correctOptionIndex": the 0-based index of the correct option.\n` +
    `Do not produce true/false questions, or any item with fewer than 4 options. ` +
    `Keep prompts and options concise. Return only the structured data requested.`
  );
}

/** Chunked to avoid blowing the call-stack/argument-count limit `String.fromCharCode(...bytes)` hits on large files. */
async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function cleanStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter(Boolean);
}

/** Validates and converts one generated item into a Draft, or null if it's malformed for its declared type. */
function validateItem(raw: RawGenerated): Draft | null {
  if (typeof raw.prompt !== "string") return null;
  const prompt = raw.prompt.trim();
  if (!prompt) return null;

  switch (raw.type) {
    case "mcq": {
      const options = cleanStrings(raw.options);
      if (options.length < 2 || options.length > 6) return null;
      if (typeof raw.correctOptionIndex !== "number") return null;
      const correctOptionIndex = Math.trunc(raw.correctOptionIndex);
      if (correctOptionIndex < 0 || correctOptionIndex >= options.length) return null;
      return {
        question: { type: "mcq", prompt, options },
        answerKey: { type: "mcq", correctOptionIndex },
      };
    }

    // No trueFalse branch: generation is mcq-only, so an item declaring
    // any other type is a model that ignored both the schema and the
    // prompt, and is dropped rather than accepted.
    default:
      return null;
  }
}

function shuffleArray<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Models have a well-documented bias toward placing an MCQ's correct
 * answer in the first slot far more often than chance would -- an
 * exploitable pattern ("always guess A"), not a cosmetic quirk. Rather
 * than trust the model to self-correct via prompt wording, this forces
 * an even split deterministically: for each group of mcq questions
 * sharing the same option count (almost always 4, per the prompt, but
 * validation allows 2-6), build a target-position list that cycles
 * 0,1,2,...,n-1,0,1,... so every slot gets used equally often (as evenly
 * as the count allows), shuffle *which question* gets which target so
 * the assignment itself isn't predictable either, then for each question
 * fully shuffle its own options (breaking any bias in the wrong answers'
 * order too) and swap the correct one into its assigned slot.
 */
function rebalanceMcqAnswerPositions(drafts: Draft[]): Draft[] {
  const byOptionCount = new Map<number, number[]>();
  drafts.forEach((draft, i) => {
    if (draft.question.type !== "mcq") return;
    const n = draft.question.options.length;
    const list = byOptionCount.get(n);
    if (list) list.push(i);
    else byOptionCount.set(n, [i]);
  });

  const result = [...drafts];
  for (const [numOptions, indices] of byOptionCount) {
    const targets = shuffleArray(indices.map((_, k) => k % numOptions));
    indices.forEach((draftIdx, k) => {
      const draft = result[draftIdx];
      if (draft.question.type !== "mcq" || draft.answerKey.type !== "mcq") return;
      const originalCorrectIndex = draft.answerKey.correctOptionIndex;

      const tagged = shuffleArray(
        draft.question.options.map((text, idx) => ({ text, correct: idx === originalCorrectIndex }))
      );
      const options = tagged.map((t) => t.text);
      const shuffledCorrectIndex = tagged.findIndex((t) => t.correct);
      const target = targets[k];
      if (shuffledCorrectIndex !== target) {
        [options[shuffledCorrectIndex], options[target]] = [options[target], options[shuffledCorrectIndex]];
      }

      result[draftIdx] = {
        question: { ...draft.question, options },
        answerKey: { ...draft.answerKey, correctOptionIndex: target },
      };
    });
  }
  return result;
}

/**
 * Builds the attempt order: the creator's chosen provider first, then any
 * other configured one as a fallback, with providers currently in
 * rate-limit cooldown pushed to the back (but never dropped -- the
 * cooldown is a hint, and trying a cooling provider beats not generating
 * at all when it's the only one left).
 */
export function providerChain(creds: AiCredentials, now: number): AiProvider[] {
  const configured = PROVIDERS.filter((p) => p.isConfigured(creds));
  const preferredFirst = configured.sort((a, b) => {
    if (a.id === creds.preferred) return -1;
    if (b.id === creds.preferred) return 1;
    return 0;
  });
  const ready = preferredFirst.filter((p) => !isCoolingDown(p.id, now));
  const cooling = preferredFirst.filter((p) => isCoolingDown(p.id, now));
  return [...ready, ...cooling];
}

/**
 * Requests `count` questions in a single call (never one call per
 * question -- stays well inside free-tier rate limits). Invalid items are
 * dropped, not coerced -- a silently-wrong answer key is worse than one
 * fewer question.
 *
 * Falls back down the provider chain, but only on failures that happened
 * *before* the model generated anything (see `AiFailureKind`). A reply
 * that arrived and was unusable fails hard instead: the quota is already
 * spent and asking a second provider would pay twice for a failure that
 * usually repeats.
 */
export async function generateQuestionDrafts({
  creds,
  topic,
  difficulty,
  count,
  pdfFile,
  fetchImpl,
  signal,
  now = Date.now,
}: GenerateQuestionsParams): Promise<GenerateQuestionsResult> {
  if (pdfFile && pdfFile.size > MAX_PDF_BYTES) {
    throw new Error(`PDF is too large (max ${Math.floor(MAX_PDF_BYTES / (1024 * 1024))}MB)`);
  }

  const chain = providerChain(creds, now());
  if (chain.length === 0) {
    throw new Error("no AI provider is set up -- connect OpenRouter or add a Gemini key first");
  }

  const promptText = buildPrompt(topic, difficulty, count, !!pdfFile);
  // Encoded once and reused across attempts rather than per provider.
  const pdfBase64 = pdfFile ? await fileToBase64(pdfFile) : null;
  const request = { promptText, pdfBase64, pdfFilename: pdfFile?.name ?? null };

  let text: string | null = null;
  let usedProvider: ProviderId | null = null;
  let fellBackFrom: ProviderId | undefined;
  let lastError: unknown = null;

  for (const provider of chain) {
    if (pdfBase64 && !provider.supportsPdf) continue;
    try {
      text = await provider.generate(request, creds, { fetchImpl, signal });
      usedProvider = provider.id;
      break;
    } catch (err) {
      lastError = err;
      const kind = err instanceof AiProviderError ? err.kind : "network";
      if (kind === "rate-limit") cooldowns.set(provider.id, now() + COOLDOWN_MS);
      if (!canFallBackAfter(kind)) throw err;
      if (!fellBackFrom) fellBackFrom = provider.id;
    }
  }

  if (text === null || usedProvider === null) {
    throw lastError instanceof Error ? lastError : new Error("every AI provider failed");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AiProviderError("the AI's reply wasn't valid JSON", "bad-response", usedProvider);
  }

  const questions = (parsed as Record<string, unknown> | null)?.[QUESTIONS_KEY];
  if (!Array.isArray(questions)) {
    throw new AiProviderError("the AI's reply was missing a questions array", "bad-response", usedProvider);
  }

  const drafts: Draft[] = [];
  for (const item of questions as RawGenerated[]) {
    const draft = validateItem(item);
    if (draft) drafts.push(draft);
  }

  const shuffled = rebalanceMcqAnswerPositions(drafts);
  return {
    drafts: shuffled,
    requested: count,
    usedProvider,
    ...(fellBackFrom && fellBackFrom !== usedProvider ? { fellBackFrom } : {}),
  };
}
