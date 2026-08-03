import { useState } from "react";
import { generateMcqDrafts, type Difficulty } from "../aiQuestionGen";
import { getGeminiApiKey, saveGeminiApiKey } from "../aiSettings";
import { useLog } from "../log";
import { describeError } from "../solana";
import { MAX_QUESTIONS } from "../questionTypes";
import type { Draft } from "./QuestionEditor";

export default function AiQuestionPanel({
  existingCount,
  onGenerated,
}: {
  existingCount: number;
  onGenerated: (drafts: Draft[]) => void;
}) {
  const { log } = useLog();
  const [apiKey, setApiKey] = useState(() => getGeminiApiKey() ?? "");
  const [topic, setTopic] = useState("");
  const [difficulty, setDifficulty] = useState<Difficulty>("medium");
  const [count, setCount] = useState(5);
  const [busy, setBusy] = useState(false);

  const remaining = Math.max(MAX_QUESTIONS - existingCount, 0);

  const handleApiKeyChange = (value: string) => {
    setApiKey(value);
    saveGeminiApiKey(value);
  };

  const handleGenerate = async () => {
    if (!apiKey.trim()) {
      log("error: paste a Gemini API key first");
      return;
    }
    if (!topic.trim()) {
      log("error: enter a topic first");
      return;
    }
    const requested = Math.min(Math.max(count, 1), remaining);
    if (requested <= 0) return;

    setBusy(true);
    try {
      const { drafts, requested: askedFor } = await generateMcqDrafts({
        apiKey: apiKey.trim(),
        topic: topic.trim(),
        difficulty,
        count: requested,
      });
      if (drafts.length === 0) {
        log("error: the AI didn't return any usable questions -- try a different topic or fewer questions");
        return;
      }
      onGenerated(drafts);
      log(
        drafts.length < askedFor
          ? `generated ${drafts.length} of ${askedFor} requested questions (some were dropped as malformed)`
          : `generated ${drafts.length} question(s) -- review them below before creating the session`
      );
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h2>Generate questions with AI</h2>
      <p className="hint">
        Optional. Uses your own free Gemini API key, sent directly from your browser to Google -- it's never seen
        by DecExam. Get one at{" "}
        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
          aistudio.google.com/apikey
        </a>
        . Generated questions land in the list below with everything else, fully editable -- review, edit, or
        remove any of them before creating the session.
      </p>
      <label>
        Gemini API key
        <input
          type="password"
          value={apiKey}
          onChange={(e) => handleApiKeyChange(e.target.value)}
          placeholder="paste your free API key"
        />
      </label>
      <label>
        Topic
        <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. photosynthesis" />
      </label>
      <label>
        Difficulty
        <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as Difficulty)}>
          <option value="easy">Easy</option>
          <option value="medium">Medium</option>
          <option value="hard">Hard</option>
        </select>
      </label>
      <label>
        Number of questions ({remaining} remaining of {MAX_QUESTIONS})
        <input
          type="number"
          min={1}
          max={remaining}
          value={count}
          onChange={(e) => setCount(Number(e.target.value))}
        />
      </label>
      <button disabled={busy || remaining <= 0} onClick={handleGenerate}>
        {busy ? "Generating..." : "Generate"}
      </button>
    </section>
  );
}
