import { useState } from "react";
import { generateQuestionDrafts, MAX_PDF_BYTES, type Difficulty } from "../aiQuestionGen";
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
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const remaining = Math.max(MAX_QUESTIONS - existingCount, 0);

  const handleApiKeyChange = (value: string) => {
    setApiKey(value);
    saveGeminiApiKey(value);
  };

  const handlePdfChange = (file: File | null) => {
    if (!file) {
      setPdfFile(null);
      return;
    }
    if (file.type !== "application/pdf") {
      log("error: that's not a PDF file");
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      log(`error: PDF is too large (max ${Math.floor(MAX_PDF_BYTES / (1024 * 1024))}MB)`);
      return;
    }
    setPdfFile(file);
  };

  const handleGenerate = async () => {
    if (!apiKey.trim()) {
      log("error: paste a Gemini API key first");
      return;
    }
    if (!topic.trim() && !pdfFile) {
      log("error: enter a topic or upload a PDF first");
      return;
    }
    const requested = Math.min(Math.max(count, 1), remaining);
    if (requested <= 0) return;

    setBusy(true);
    try {
      const { drafts, requested: askedFor } = await generateQuestionDrafts({
        apiKey: apiKey.trim(),
        topic: topic.trim(),
        difficulty,
        count: requested,
        pdfFile,
      });
      if (drafts.length === 0) {
        log("error: the AI didn't return any usable questions -- try a different topic or fewer questions");
        return;
      }
      onGenerated(drafts);
      log(
        drafts.length < askedFor
          ? `generated ${drafts.length} of ${askedFor} requested questions (some were dropped as malformed)`
          : `generated ${drafts.length} question(s) -- review them below before creating the test`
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
      {/* Four things have to survive any trimming here: that this is
          optional, that the key goes browser-to-Google and not through us
          (the creator is being asked to paste a credential), where to get
          one, and that the output is multiple-choice only. The rest --
          that generated questions are editable -- the cards below
          demonstrate on their own, so it gets a clause rather than a
          sentence. */}
      <p className="hint">
        Optional. Uses your own free Gemini key, sent from your browser straight to Google -- never seen by
        DecExam. Get one at{" "}
        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
          aistudio.google.com/apikey
        </a>
        . Multiple-choice only; add any true/false questions yourself. Generated questions appear below,
        fully editable before you create the test.
      </p>
      {/* A .reg-field, not a bare <label>: the base label rule is flex with
          space-between, which left the caption at one edge and the input at
          the other while every other field in this card stacks. One shape
          per card. */}
      <div className="ai-key-field reg-field">
        <label htmlFor="ai-key">Gemini API key</label>
        <input
          id="ai-key"
          type="password"
          value={apiKey}
          onChange={(e) => handleApiKeyChange(e.target.value)}
          placeholder="paste your free API key"
        />
      </div>
      {/* Topic and its optional PDF side by side, 70/30 -- see
          .ai-source-row. They are the same decision (what the questions
          are drawn from), and a topic needs the room to be typed in while
          a file button needs only its own width. */}
      <div className="ai-source-row">
      <div className="reg-field">
        <label htmlFor="ai-topic">
          Topic{pdfFile ? " (optional -- narrows focus within the PDF)" : ""}
        </label>
        <textarea
          id="ai-topic"
          rows={1}
          className="answer-input full-width"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          placeholder="e.g. photosynthesis"
        />
      </div>
      <div className="reg-field">
        <label htmlFor="ai-pdf">Source PDF (optional)</label>
        <div className="row wrap">
          <input
            id="ai-pdf"
            type="file"
            accept="application/pdf"
            onChange={(e) => {
              handlePdfChange(e.target.files?.[0] ?? null);
              e.target.value = "";
            }}
          />
          {pdfFile && (
            <span className="row" style={{ gap: 6 }}>
              <span className="mono" style={{ fontSize: "0.78rem" }}>
                {pdfFile.name}
              </span>
              <button type="button" onClick={() => setPdfFile(null)}>
                x
              </button>
            </span>
          )}
        </div>
      </div>
      </div>
      {pdfFile && (
        <p className="hint" style={{ marginTop: -8 }}>
          Questions will be grounded in this document's actual content instead of a generic topic (max{" "}
          {Math.floor(MAX_PDF_BYTES / (1024 * 1024))}MB).
        </p>
      )}
      {/* Both short controls and the action they feed on one row. The bare
          <label> rule is flex with space-between, which flings a small
          select to the far right edge of the card; inside .reg-field the
          caption sits above its control instead, the same way every field
          on the Create test form above does.
          Its own class rather than .reg-form-grid: that grid is a
          two-equal-columns contract a dozen forms rely on, and this row is
          two fields plus a content-width button aligned to their inputs
          -- see .ai-controls. */}
      <div className="ai-controls">
        <div className="reg-field">
          <label htmlFor="ai-difficulty">Difficulty</label>
          <select
            id="ai-difficulty"
            value={difficulty}
            onChange={(e) => setDifficulty(e.target.value as Difficulty)}
          >
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </select>
        </div>
        <div className="reg-field">
          <label htmlFor="ai-count">Number of questions</label>
          <div className="input-suffix">
            <input
              id="ai-count"
              type="number"
              min={1}
              max={remaining}
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
            />
            <span className="input-suffix-text">
              {remaining} remaining of {MAX_QUESTIONS}
            </span>
          </div>
        </div>
        <button disabled={busy || remaining <= 0} onClick={handleGenerate}>
          {busy ? "Generating..." : "Generate"}
        </button>
      </div>
    </section>
  );
}
