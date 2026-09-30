import { useCallback, useEffect, useRef, useState } from "react";
import { generateQuestionDrafts, MAX_PDF_BYTES, providerById, type Difficulty } from "../aiQuestionGen";
import {
  clearProviderKey,
  loadAiCredentials,
  setPreferredProvider,
  setProviderKey,
} from "../aiSettings";
import { AUTH_MESSAGE_SOURCE, startOpenRouterAuth, type AuthMessage } from "../ai/pkce";
import type { ProviderId } from "../ai/types";
import { useLog } from "../log";
import { describeError } from "../errors";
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
  const [creds, setCreds] = useState(loadAiCredentials);
  // Defaults to OpenRouter for a first-time creator: it's the path with
  // nothing to paste. A stored preference always wins.
  const [provider, setProvider] = useState<ProviderId>(() => creds.preferred ?? "openrouter");
  const [topic, setTopic] = useState("");
  const [difficulty, setDifficulty] = useState<Difficulty>("medium");
  const [count, setCount] = useState(5);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState(false);
  /**
   * The one piece of local error state. A blocked popup needs an
   * actionable button beside the explanation, and a toast that expires
   * in a few seconds can't carry one -- especially while the creator's
   * attention is on a window that just failed to open.
   */
  const [connectHint, setConnectHint] = useState<string | null>(null);
  /** Provenance of the last run. Toasts expire; which model wrote a test's questions is worth keeping on screen. */
  const [lastRun, setLastRun] = useState<string | null>(null);

  const remaining = Math.max(MAX_QUESTIONS - existingCount, 0);
  const openRouterConnected = !!creds.openrouter;
  const geminiKey = creds.gemini ?? "";
  const activeConfigured = provider === "openrouter" ? openRouterConnected : !!geminiKey.trim();
  const bothConfigured = openRouterConnected && !!geminiKey.trim();

  const refreshCreds = useCallback(() => setCreds(loadAiCredentials()), []);

  const handleProviderChange = (id: ProviderId) => {
    setProvider(id);
    setConnectHint(null);
    setCreds(setPreferredProvider(id));
  };

  const handleGeminiKeyChange = (value: string) => {
    setCreds(setProviderKey("gemini", value));
  };

  const handleDisconnect = () => {
    setCreds(clearProviderKey("openrouter"));
    // Deleting the local copy is not revocation -- the key OpenRouter
    // issued stays valid until the creator removes it there.
    log("disconnected from OpenRouter -- to revoke the key itself, remove it at openrouter.ai/settings/keys");
  };

  const popupRef = useRef<Window | null>(null);

  const beginAuth = async (mode: "popup" | "redirect") => {
    setConnectHint(null);
    setConnecting(true);
    try {
      const outcome = await startOpenRouterAuth({
        mode,
        returnTo: window.location.pathname + window.location.search,
      });
      if (outcome.status === "popup-blocked") {
        setConnecting(false);
        setConnectHint("blocked");
        return;
      }
      if (outcome.status === "popup-open") popupRef.current = outcome.popup;
    } catch (err) {
      setConnecting(false);
      log(`error: ${describeError(err)}`);
    }
  };

  /**
   * Two ways the popup can finish: it posts a result, or the creator
   * closes it. The poll covers the close case and any dropped message --
   * on waking we just re-read storage, since the callback writes the key
   * there rather than sending it over postMessage.
   */
  useEffect(() => {
    if (!connecting) return;

    const settle = (failure?: string) => {
      setConnecting(false);
      popupRef.current = null;
      refreshCreds();
      if (failure) log(`error: ${failure}`);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as AuthMessage | undefined;
      if (data?.source !== AUTH_MESSAGE_SOURCE) return;
      if (data.ok) {
        settle();
        log("connected to OpenRouter -- no API key to paste");
      } else {
        settle(data.message ?? "OpenRouter sign-in failed");
      }
    };

    window.addEventListener("message", onMessage);
    const poll = window.setInterval(() => {
      if (popupRef.current?.closed) {
        const before = loadAiCredentials().openrouter;
        settle();
        if (before) log("connected to OpenRouter -- no API key to paste");
      }
    }, 500);
    // Don't leave the button spinning forever if the popup is orphaned.
    const deadline = window.setTimeout(() => settle(), 5 * 60 * 1000);

    return () => {
      window.removeEventListener("message", onMessage);
      window.clearInterval(poll);
      window.clearTimeout(deadline);
    };
  }, [connecting, log, refreshCreds]);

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
    if (!activeConfigured) {
      log(
        provider === "openrouter"
          ? "error: connect to OpenRouter first"
          : "error: paste a Gemini API key first"
      );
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
      const {
        drafts,
        requested: askedFor,
        usedProvider,
        fellBackFrom,
      } = await generateQuestionDrafts({
        creds,
        topic: topic.trim(),
        difficulty,
        count: requested,
        pdfFile,
      });
      if (drafts.length === 0) {
        log(
          pdfFile && usedProvider === "openrouter"
            ? "error: no usable questions -- that PDF may have no selectable text, try Gemini or a text-based PDF"
            : "error: the AI didn't return any usable questions -- try a different topic or fewer questions"
        );
        return;
      }
      onGenerated(drafts);

      const usedLabel = providerById(usedProvider).label;
      setLastRun(usedLabel);
      // A fallback still succeeded, so this keeps the success tone --
      // log.tsx derives it from the "error:"/"info:" prefix.
      const via = fellBackFrom ? ` with ${usedLabel} -- ${providerById(fellBackFrom).label} was unavailable` : "";
      log(
        drafts.length < askedFor
          ? `generated ${drafts.length} of ${askedFor} requested questions${via} (some were dropped as malformed)`
          : `generated ${drafts.length} question(s)${via} -- review them below before creating the test`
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
          optional, that the request goes browser-to-provider and not
          through us (the creator is being asked for a credential), how to
          get access, and that the output is multiple-choice only. The
          rest -- that generated questions are editable -- the cards below
          demonstrate on their own, so it gets a clause rather than a
          sentence. */}
      <p className="hint">
        Optional. Sent from your browser straight to the provider you pick -- never seen by DecExam.{" "}
        {provider === "openrouter" ? (
          <>Sign in to OpenRouter in one click; there's no key to paste and the free tier costs nothing.</>
        ) : (
          <>
            Uses your own free Gemini key. Get one at{" "}
            <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
              aistudio.google.com/apikey
            </a>
            .
          </>
        )}{" "}
        Multiple-choice only; add any true/false questions yourself. Generated questions appear below, fully
        editable before you create the test.
      </p>

      {/* A .reg-field, not a bare <label>: the base label rule is flex with
          space-between, which left the caption at one edge and the input at
          the other while every other field in this card stacks. One shape
          per card. */}
      <div className="ai-key-field reg-field">
        <label htmlFor="ai-provider">AI provider</label>
        <select
          id="ai-provider"
          value={provider}
          onChange={(e) => handleProviderChange(e.target.value as ProviderId)}
        >
          <option value="openrouter">OpenRouter -- sign in, no key to paste</option>
          <option value="gemini">Google Gemini -- paste your own key</option>
        </select>
      </div>

      {provider === "openrouter" ? (
        <div className="ai-key-field reg-field">
          <label>OpenRouter account</label>
          <div className="row wrap" style={{ gap: 8 }}>
            {openRouterConnected ? (
              <>
                <span className="badge badge-success">Connected</span>
                <button type="button" onClick={handleDisconnect}>
                  Disconnect
                </button>
              </>
            ) : (
              <button type="button" disabled={connecting} onClick={() => beginAuth("popup")}>
                {connecting ? "Connecting..." : "Connect OpenRouter"}
              </button>
            )}
          </div>
          {connectHint === "blocked" && (
            <p className="hint">
              Your browser blocked the sign-in window.{" "}
              <button type="button" onClick={() => beginAuth("redirect")}>
                Continue in this tab
              </button>{" "}
              -- any questions you've already added here will be lost.
            </p>
          )}
        </div>
      ) : (
        <div className="ai-key-field reg-field">
          <label htmlFor="ai-key">Gemini API key</label>
          <input
            id="ai-key"
            type="password"
            value={geminiKey}
            onChange={(e) => handleGeminiKeyChange(e.target.value)}
            placeholder="paste your free API key"
          />
        </div>
      )}

      {/* Above Topic and the PDF picker on purpose -- this needs reading
          before exam content is committed, not after. */}
      {provider === "openrouter" && (
        <p className="ai-privacy-note">
          <strong>Free models may train on what you send.</strong> OpenRouter's free tier can share prompts
          with the model provider. Exam questions and source PDFs are sensitive -- turn this off in your{" "}
          <a href="https://openrouter.ai/settings/privacy" target="_blank" rel="noreferrer">
            OpenRouter privacy settings
          </a>
          , or use Gemini instead.
        </p>
      )}

      {bothConfigured && (
        <p className="hint">
          If {provider === "openrouter" ? "OpenRouter" : "Gemini"} is unavailable, DecExam will try the other
          one and tell you which answered.
        </p>
      )}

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
          {provider === "openrouter" &&
            " OpenRouter's free PDF reader extracts embedded text only -- a scanned PDF (photos of pages) won't work, but Gemini reads those."}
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
      {lastRun && <p className="hint">Last generated by {lastRun}.</p>}
    </section>
  );
}
