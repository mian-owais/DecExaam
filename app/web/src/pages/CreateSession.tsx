import { useState } from "react";
import { useNavigate } from "react-router-dom";
import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { useAnchorWallet, useWallet } from "@solana/wallet-adapter-react";
import Icon from "../components/Icon";
import QuestionEditor, { Draft, newDraft } from "../components/QuestionEditor";
import AiQuestionPanel from "../components/AiQuestionPanel";
import ImportQuestionsPanel from "../components/ImportQuestionsPanel";
import ExamSummary from "../components/ExamSummary";
import { useLog } from "../log";
import { saveAnswerKey } from "../answerKeyStore";
import { savePaperKey } from "../paperKeyStore";
import { saveRecentSession } from "../recentSession";
import { answerKeyCommitment, canonicalizeAnswerKeyEntry, computeAnswerByteCap } from "../answerKey";
import { encryptPaper } from "../paperCrypto";
import { storage } from "../storage";
import { describeError, programFor, sha256, testSessionPda } from "../solana";
import { MAX_QUESTIONS, type Question, type QuestionType } from "../questionTypes";
import { totalOtherImageBytes, MAX_TOTAL_QUESTION_IMAGE_BYTES } from "../questionImage";
import { upsertTestListing } from "../testListingApi";
import { useEnsureTeacherSession } from "../teacherAuth";
import { useCreatorAuth } from "../creatorAuth";
import { recordTest } from "../creatorApi";
import { FREE_MAX_TESTS, FREE_MAX_MCQS } from "../pricingRules";

// Mirrors MAX_SESSION_NAME_LEN in programs/decexam/src/state.rs.
const MAX_SESSION_NAME_LEN = 80;

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0) throw new Error("salt hex must have an even length");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function splitTokens(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Formats a Date for an `<input type="datetime-local">` value, in the
 *  browser's local time (that input has no timezone of its own). */
function toDatetimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`;
}

const DATE_PREVIEW_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: "full",
  timeStyle: "short",
};

function validateDraft(index: number, draft: Draft) {
  const label = `Question ${index + 1}`;
  if (!draft.question.prompt.trim()) throw new Error(`${label}: prompt is required`);
  switch (draft.question.type) {
    case "mcq": {
      const options = draft.question.options.map((o) => o.trim()).filter(Boolean);
      if (options.length < 2) throw new Error(`${label}: needs at least 2 options`);
      if (draft.answerKey.type !== "mcq" || draft.answerKey.correctOptionIndex >= options.length) {
        throw new Error(`${label}: pick a valid correct option`);
      }
      break;
    }
    case "trueFalse":
      break;
  }
}

export default function CreateSession() {
  const navigate = useNavigate();
  const { publicKey } = useWallet();
  const anchorWallet = useAnchorWallet();
  const { log } = useLog();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const [sessionName, setSessionName] = useState("");
  const [signersText, setSignersText] = useState("");
  const [threshold, setThreshold] = useState(1);
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [startDateTime, setStartDateTime] = useState(() => toDatetimeLocalValue(new Date(Date.now() + 5 * 60 * 1000)));
  /**
   * The blinding factor for the answer-key commitment, generated once per
   * form and never shown.
   *
   * It used to be an editable hex field with a "new" button beside it.
   * Nothing about it is a decision a creator should be asked to make:
   * 32 random bytes is always the right answer, and a hand-typed value can
   * only be worse -- a short or guessable salt would let someone brute-
   * force the committed answer key before it is revealed. No setter, so it
   * cannot be weakened.
   */
  const [saltHex] = useState(() => randomHex(32));
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const ensureTeacherSession = useEnsureTeacherSession();
  // RequireApprovedCreator (App.tsx) has already run checkStatus() before
  // this component ever mounts -- freeTestsUsed/tier are already in
  // context by the time this renders, no extra fetch or signature prompt
  // needed just to read them here. tier is admin-assigned (AdminCreators.tsx)
  // -- there's no picker here anymore, just enforcement of whatever the
  // account already has.
  const { tier, freeTestsUsed, checkStatus } = useCreatorAuth();

  // Discovery metadata for the self-service student dashboard -- none of
  // this exists on-chain (TestSession has no description/seats field), so
  // it's stored separately and is entirely optional: a test with no listing
  // here simply doesn't show up as an open test to browse, but direct
  // registration (RegisterStudents.tsx) still works. Registration has no
  // separately configurable open/close window -- it's simply open until
  // the exam's own scheduled start time above (see
  // api/tests/[pda]/requests.ts).
  const [listOrgName, setListOrgName] = useState("");
  const [listDescription, setListDescription] = useState("");
  const [listEligibility, setListEligibility] = useState("");
  const [listSeats, setListSeats] = useState("");
  const [listAllowCancel, setListAllowCancel] = useState(true);
  const [publishListing, setPublishListing] = useState(false);

  const startDate = startDateTime ? new Date(startDateTime) : null;
  const startDateValid = !!startDate && !Number.isNaN(startDate.getTime());

  // MAX_QUESTIONS (120) already caps every test regardless of tier, so
  // Extended never has its own count-based check below -- only Free can
  // stop fitting the current draft list.
  const freeFitsMcqCount = drafts.length <= FREE_MAX_MCQS;
  const freeTestsRemaining = Math.max(0, FREE_MAX_TESTS - freeTestsUsed);

  const updateDraft = (i: number, draft: Draft) =>
    setDrafts((ds) => ds.map((d, di) => (di === i ? draft : d)));
  const removeDraft = (i: number) => setDrafts((ds) => ds.filter((_, di) => di !== i));
  const addDraft = (type: QuestionType) => setDrafts((ds) => [...ds, newDraft(type)]);

  const toggleSelected = (i: number) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  const selectAll = () => setSelected(new Set(drafts.map((_, i) => i)));
  const clearSelection = () => setSelected(new Set());
  const removeSelected = () => {
    setDrafts((ds) => ds.filter((_, i) => !selected.has(i)));
    setSelected(new Set());
  };

  const handleInitialize = async () => {
    setBusy(true);
    try {
      if (!anchorWallet || !publicKey) throw new Error("connect a wallet first");
      const trimmedName = sessionName.trim();
      if (!trimmedName) throw new Error("give this test a name");
      if (trimmedName.length > MAX_SESSION_NAME_LEN) {
        throw new Error(`test name exceeds ${MAX_SESSION_NAME_LEN} characters`);
      }
      if (drafts.length === 0) throw new Error("add at least one question");
      if (drafts.length > MAX_QUESTIONS) throw new Error(`too many questions -- max is ${MAX_QUESTIONS}`);
      drafts.forEach((d, i) => validateDraft(i, d));
      // Belt-and-braces re-check of the same budget QuestionEditor already
      // enforces per-upload -- the encrypted paper (prompts + options +
      // every question's image) has to fit in one PUT to api/storage/[key].ts,
      // held under Vercel's 4.5MB request-body limit.
      const totalImageBytes = totalOtherImageBytes(
        drafts.map((d) => d.question.imageDataUri),
        -1
      );
      if (totalImageBytes > MAX_TOTAL_QUESTION_IMAGE_BYTES) {
        throw new Error(
          `this test's question images add up to too much data (max ${Math.round(MAX_TOTAL_QUESTION_IMAGE_BYTES / 1024 / 1024)}MB total) -- remove or shrink some images.`
        );
      }

      // Checked here, before a wallet signature is ever prompted for --
      // a doomed free-tier submission should fail instantly, not after
      // someone's already approved a transaction for it. Extended has no
      // separate check: MAX_QUESTIONS === EXTENDED_MAX_MCQS, already
      // enforced above.
      if (tier === "free") {
        if (!freeFitsMcqCount) {
          throw new Error(`Your plan (Free) supports up to ${FREE_MAX_MCQS} MCQs -- this test has ${drafts.length}. Remove some questions, or ask an admin to move your account to the Extended plan.`);
        }
        if (freeTestsRemaining <= 0) {
          throw new Error(`You've used all ${FREE_MAX_TESTS} free tests. Ask an admin to move your account to the Extended plan to keep creating tests.`);
        }
      }

      const program = programFor(anchorWallet);
      const signers = splitTokens(signersText).map((s) => new PublicKey(s));
      if (signers.length === 0) throw new Error("add at least one signer pubkey");
      if (threshold < 1 || threshold > signers.length) {
        throw new Error(`threshold must be between 1 and ${signers.length}`);
      }

      const testId = new anchor.BN(Date.now());
      const pda = testSessionPda(publicKey, testId);

      const questions: Question[] = drafts.map((d) => d.question);
      const paperBytes = new TextEncoder().encode(JSON.stringify(questions));
      // Hash the plaintext (checked client-side once the content key is
      // revealed -- see ResultsPage.tsx/TakeTest.tsx), then encrypt before
      // upload: the storage layer only ever sees ciphertext, so serving it
      // to anyone at any time reveals nothing until the key is separately
      // revealed via reveal_content_key.
      setStatus("Uploading question paper…");
      const questionsContentHash = await sha256(paperBytes);
      const { key: contentKey, ciphertext } = await encryptPaper(paperBytes);
      const { uri: questionsUri } = await storage.put(ciphertext);
      const contentKeyCommitment = await sha256(contentKey);

      const table = drafts.map((d) => canonicalizeAnswerKeyEntry(d.answerKey));
      const salt = hexToBytes(saltHex);
      const commitment = await answerKeyCommitment(table, salt);
      // Sizes CandidateSubmission/TestSession to what this exam actually
      // needs instead of the flat MAX_ANSWER_BYTES ceiling every question
      // used to pay for regardless of type -- see computeAnswerByteCap's
      // own doc comment.
      const answerByteCap = computeAnswerByteCap(drafts.map((d) => d.answerKey));

      if (!startDateValid || !startDate) throw new Error("pick a valid scheduled start date and time");
      const startTime = Math.floor(startDate.getTime() / 1000);
      if (startTime <= Math.floor(Date.now() / 1000)) {
        throw new Error("scheduled start must be in the future");
      }

      setStatus("Waiting for wallet approval…");
      await program.methods
        .initializeTestSession(
          testId,
          trimmedName,
          signers,
          threshold,
          new anchor.BN(startTime),
          drafts.length,
          new anchor.BN(durationMinutes * 60),
          Array.from(questionsContentHash),
          questionsUri,
          Array.from(contentKeyCommitment),
          Array.from(commitment),
          answerByteCap
        )
        .accounts({ authority: publicKey })
        .rpc();

      saveAnswerKey(
        pda,
        questions,
        drafts.map((d) => d.answerKey),
        salt
      );
      savePaperKey(pda, contentKey);
      saveRecentSession(pda.toBase58());
      log(`test initialized: ${pda.toBase58()}`);

      // Mandatory, unlike the listing publish below -- every test needs
      // this record regardless of tier, since it's what a free-tier
      // credit gets consumed against and what the free-tier student cap
      // (RegisterStudents.tsx, api/tests/[pda]/requests.ts) reads. Still
      // best-effort in the sense that the on-chain test already exists
      // either way -- failing here has nothing productive left to block.
      try {
        await ensureTeacherSession();
        await recordTest({ testPda: pda.toBase58(), mcqCount: drafts.length });
        if (tier === "free") await checkStatus().catch(() => {});
      } catch (err) {
        log(`error: test created, but recording its pricing tier failed -- ${describeError(err)}`);
      }

      // Best-effort, and only if the creator opted in: the test itself
      // already exists on-chain regardless of whether this succeeds, so a
      // failure here (e.g. no DB configured yet) must never block
      // navigation to the newly created test.
      if (publishListing) {
        try {
          await ensureTeacherSession();
          await upsertTestListing(pda.toBase58(), {
            title: trimmedName,
            creatorOrgName: listOrgName.trim() || undefined,
            description: listDescription.trim() || undefined,
            eligibility: listEligibility.trim() || undefined,
            capacitySeats: listSeats.trim() ? Number(listSeats) : null,
            allowCancellation: listAllowCancel,
          });
        } catch (err) {
          log(`error: test created, but publishing its listing failed -- students can still be registered directly -- ${describeError(err)}`);
        }
      }

      navigate(`/session/${pda.toBase58()}`);
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
      setStatus(null);
    }
  };

  // --- Validation, derived rather than stored, so it can never go stale ---
  const signerTokens = splitTokens(signersText);
  const invalidSigners = signerTokens.filter((t) => {
    try {
      new PublicKey(t);
      return false;
    } catch {
      return true;
    }
  });
  const signerCount = signerTokens.length;
  const thresholdValid = signerCount > 0 && threshold >= 1 && threshold <= signerCount;
  const securityReady = signerCount > 0 && invalidSigners.length === 0 && thresholdValid;
  const nameValid = sessionName.trim().length > 0;
  const durationValid = Number.isFinite(durationMinutes) && durationMinutes >= 1;
  const canCreate = nameValid && securityReady && startDateValid && durationValid;

  // Same four conditions `canCreate` is built from, named for the summary
  // panel. Derived from the identical expressions rather than restated, so
  // the list can never say "ready" while the button stays disabled.
  const readiness = [
    { label: "Give the test a name", done: nameValid },
    { label: "Add at least one valid signer", done: signerCount > 0 && invalidSigners.length === 0 },
    { label: "Set a threshold within the signer count", done: thresholdValid },
    { label: "Set a start time in the future", done: startDateValid },
    { label: "Set a duration of at least 1 minute", done: durationValid },
  ];

  return (
    <>
      <div className="create-layout">
      <div className="create-main">
      <section className="card">
        <header className="form-head">
          <h2>Create test</h2>
          <p className="hint">Configure your examination and security settings.</p>
        </header>

        <div className="form-section">
          <h3 className="form-section-title">Basic information</h3>
          <div className="reg-form-grid">
            <div className="reg-field span-2">
              <label htmlFor="test-name">
                Test name<span className="required-mark" aria-hidden="true">*</span>
              </label>
              {/* A textarea, not an input, because a test name runs to 80
                  characters and an input cannot wrap -- the end of a long
                  name scrolled out of sight while typing it. Newlines are
                  stripped on the way in: the name is a single-line
                  on-chain string, and pasting a multi-line title should
                  not smuggle one in. */}
              <textarea
                id="test-name"
                className="test-name-input"
                rows={2}
                required
                value={sessionName}
                onChange={(e) => setSessionName(e.target.value.replace(/[\r\n]+/g, " "))}
                placeholder="e.g. Grade 10 Midterm \u2014 Physics"
                maxLength={MAX_SESSION_NAME_LEN}
                aria-describedby="test-name-help"
              />
              <div className="field-foot">
                <span className="hint" id="test-name-help">
                  Give your test a clear name students will recognise.
                </span>
                <span className="hint field-counter">
                  {sessionName.length}/{MAX_SESSION_NAME_LEN}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="form-section">
          <h3 className="form-section-title">
            <Icon name="shield" size={15} aria-hidden="true" />
            Security &amp; signers
          </h3>
          <div className="reg-form-grid">
            <div className="reg-field">
              <label htmlFor="signers">
                Authorized signers<span className="required-mark" aria-hidden="true">*</span>
              </label>
              <textarea
                id="signers"
                className="signers-input"
                rows={3}
                required
                value={signersText}
                onChange={(e) => setSignersText(e.target.value)}
                placeholder="paste one or more Solana wallet addresses"
                aria-describedby="signers-help"
                aria-invalid={invalidSigners.length > 0}
              />
              {/* Beside the label, not inside it: a <button> within a
                  <label> makes the label's click-forwarding fight the
                  button's own activation. */}
              <button
                type="button"
                className="btn-secondary"
                disabled={!publicKey}
                onClick={() =>
                  setSignersText((t) => (publicKey ? `${t}${t.trim() ? "\n" : ""}${publicKey.toBase58()}` : t))
                }
              >
                + Add my wallet
              </button>
              <span className="hint" id="signers-help">
                Add the wallets authorized to control this examination. Separate them with a space, comma or
                new line.
              </span>
              {invalidSigners.length > 0 && (
                <span className="reg-field-error" role="alert">
                  Not a valid wallet address: {invalidSigners.slice(0, 2).join(", ")}
                  {invalidSigners.length > 2 ? ` and ${invalidSigners.length - 2} more` : ""}
                </span>
              )}
              {signerCount > 0 && invalidSigners.length === 0 && (
                <span className="hint">
                  {signerCount} separate {signerCount === 1 ? "signer" : "signers"}
                </span>
              )}
            </div>

            <div className="reg-field">
              <label htmlFor="threshold">Signature threshold</label>
              <div className="input-suffix">
                <input
                  id="threshold"
                  type="number"
                  min={1}
                  max={Math.max(signerCount, 1)}
                  value={threshold}
                  onChange={(e) => setThreshold(Number(e.target.value))}
                  aria-describedby="threshold-help"
                  aria-invalid={signerCount > 0 && !thresholdValid}
                />
                <span className="input-suffix-text">of {signerCount || 1} signers</span>
              </div>
              <span className="hint" id="threshold-help">
                Number of signers required to authorize the exam.
              </span>
              {signerCount > 0 && !thresholdValid && (
                <span className="reg-field-error" role="alert">
                  Must be between 1 and {signerCount}.
                </span>
              )}
            </div>
          </div>
          <p className={`security-status ${securityReady ? "ready" : ""}`}>
            <Icon name={securityReady ? "check" : "info"} size={14} aria-hidden="true" />
            {securityReady
              ? "Security configuration ready"
              : "Add at least one valid signer wallet to continue"}
          </p>
        </div>

        <div className="form-section">
          <h3 className="form-section-title">
            <Icon name="clock" size={15} aria-hidden="true" />
            Schedule
          </h3>
          <div className="reg-form-grid">
            <div className="reg-field">
              <label htmlFor="start-at">
                Scheduled start<span className="required-mark" aria-hidden="true">*</span>
              </label>
              <input
                id="start-at"
                type="datetime-local"
                required
                value={startDateTime}
                min={toDatetimeLocalValue(new Date())}
                onChange={(e) => setStartDateTime(e.target.value)}
                aria-invalid={!startDateValid}
              />
              {startDateValid && startDate ? (
                <span className="hint">
                  Exam opens {startDate.toLocaleString(undefined, DATE_PREVIEW_FORMAT)}
                </span>
              ) : (
                <span className="reg-field-error" role="alert">
                  Pick a valid date and time.
                </span>
              )}
            </div>

            <div className="reg-field">
              <label htmlFor="duration">
                Exam duration<span className="required-mark" aria-hidden="true">*</span>
              </label>
              <div className="input-suffix">
                <input
                  id="duration"
                  type="number"
                  min={1}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value))}
                  aria-invalid={!durationValid}
                />
                <span className="input-suffix-text">minutes</span>
              </div>
              {durationValid ? (
                <span className="hint">
                  Closes {durationMinutes} {durationMinutes === 1 ? "minute" : "minutes"} after it opens.
                </span>
              ) : (
                <span className="reg-field-error" role="alert">
                  Must be at least 1 minute.
                </span>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Two sparse cards side by side rather than stacked -- both are a
          heading and one control, and stacked they pushed the question
          editors a screen further down. */}
      {/* Paired while the listing is collapsed (both cards are a heading
          and one control), full width once it is ticked -- expanded it
          grows to ~414px against Import's ~117px, leaving a 297px hole
          beside it. */}
      <div className={`card-row-2${publishListing ? " is-expanded" : ""}`}>
      <section className="card">
        <h2>Test listing details</h2>
        <label>
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input type="checkbox" checked={publishListing} onChange={(e) => setPublishListing(e.target.checked)} />
            List this test for student self-registration requests
          </span>
        </label>
        {publishListing && (
          <div className="reg-form-grid">
            <div className="reg-field">
              <label htmlFor="listing-org">Test creator / organization</label>
              <input id="listing-org" autoComplete="organization" value={listOrgName} onChange={(e) => setListOrgName(e.target.value)} placeholder="e.g. Springfield High School" />
            </div>
            <div className="reg-field">
              <label htmlFor="listing-seats">Available seats</label>
              <input id="listing-seats" type="number" min={0} value={listSeats} onChange={(e) => setListSeats(e.target.value)} placeholder="leave blank for unlimited" />
            </div>
            <div className="reg-field span-2">
              <label htmlFor="listing-description">Description</label>
              <textarea id="listing-description" value={listDescription} onChange={(e) => setListDescription(e.target.value)} />
            </div>
            <div className="reg-field span-2">
              <label>Eligibility requirements</label>
              <textarea value={listEligibility} onChange={(e) => setListEligibility(e.target.value)} />
            </div>
          </div>
        )}
        {publishListing && (
          <label style={{ marginTop: 10 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input type="checkbox" checked={listAllowCancel} onChange={(e) => setListAllowCancel(e.target.checked)} />
              Allow students to cancel a pending request themselves
            </span>
          </label>
        )}
      </section>

      <ImportQuestionsPanel existingCount={drafts.length} onImported={(gen) => setDrafts((ds) => [...ds, ...gen])} />
      </div>
      </div>

      {/* Second column, and last in the DOM on purpose: it is a read-only
          reflection of the form, so a screen reader and a keyboard user
          both reach the fields they have to fill before the panel
          describing them. Below 1100px .create-layout drops to one column
          and it lands here, under the form, which is the right order
          there too. */}
      <ExamSummary
        name={sessionName}
        questionCount={drafts.length}
        durationMinutes={durationMinutes}
        startDateTime={startDateTime}
        signerCount={signerCount}
        threshold={threshold}
        listed={publishListing}
        readiness={readiness}
      />
      </div>

      {/* Outside .create-layout deliberately. Pairing the summary with the
          question list as well would have cost that list its second
          column: .question-grid needs 818px for two tracks, and the
          panel's 280px leaves only 644px at a 1280px window and 804px at
          1440px -- so the sidebar would have undone the two-column
          question layout at every width below about 1920px. Measured. The
          summary belongs beside the form it reflects; the questions get
          the full width back here. */}
      <h2>Questions</h2>
      <AiQuestionPanel existingCount={drafts.length} onGenerated={(gen) => setDrafts((ds) => [...ds, ...gen])} />
      {drafts.length > 0 && (
        <div className="row wrap" style={{ marginBottom: 10 }}>
          <button type="button" disabled={selected.size === drafts.length} onClick={selectAll}>
            Select all
          </button>
          {selected.size > 0 && (
            <button type="button" onClick={clearSelection}>
              Clear selection
            </button>
          )}
          <button type="button" disabled={selected.size === 0} onClick={removeSelected}>
            Remove selected ({selected.size})
          </button>
        </div>
      )}
      {/* Two per row from roughly a 900px window up. 120 question cards
          at ~400px each is the whole page, and a full-width card wastes
          most of its width -- see .question-grid, where the floor is
          derived from measured content widths. auto-fit means no media
          query: it becomes one column when a column would drop below
          400px. */}
      <div className="question-grid">
      {drafts.map((draft, i) => (
        <QuestionEditor
          key={i}
          index={i}
          draft={draft}
          onChange={(d) => updateDraft(i, d)}
          onRemove={() => removeDraft(i)}
          selected={selected.has(i)}
          onToggleSelect={() => toggleSelected(i)}
          otherImageBytes={totalOtherImageBytes(
            drafts.map((d) => d.question.imageDataUri),
            i
          )}
        />
      ))}
      </div>

      {/* One action bar, not two full `.card`s back to back -- "add a
          question" and "submit the test" are the two closely-related next
          steps here, and each getting its own 20px-padded card (meant for
          content-bearing sections) read as two disconnected, mostly-empty
          boxes. */}
      <section className="card create-actions">
        <div className="action-bar">
          <div className="row wrap">
            <button type="button" onClick={() => addDraft("mcq")}>
              + Multiple choice
            </button>
            <button type="button" onClick={() => addDraft("trueFalse")}>
              + True/False
            </button>
          </div>
          <div className="row wrap">
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => navigate(-1)}>
              Cancel
            </button>
            <button
              className="btn-primary"
              disabled={busy || !publicKey || !canCreate}
              onClick={handleInitialize}
            >
              {busy && <span className="btn-spinner" aria-hidden="true" />}
              {status ?? "Create test"}
            </button>
          </div>
        </div>
        {/* Says what the button is about to do before it is pressed,
            rather than a modal in the way of every single creation. The
            schedule is the part worth re-reading -- an exam created with
            the wrong window cannot be re-opened once it has passed. */}
        {!busy && canCreate && startDate && (
          <p className="hint create-summary">
            <Icon name="info" size={13} aria-hidden="true" />
            Creates an on-chain test with {drafts.length} {drafts.length === 1 ? "question" : "questions"},
            opening {startDate.toLocaleString(undefined, DATE_PREVIEW_FORMAT)} for {durationMinutes}{" "}
            {durationMinutes === 1 ? "minute" : "minutes"}.
          </p>
        )}
        {!busy && !canCreate && (
          <p className="hint">Complete the required fields above to create this test.</p>
        )}
        {status && <p className="hint">This can take a few seconds on a slow connection.</p>}
      </section>
    </>
  );
}
