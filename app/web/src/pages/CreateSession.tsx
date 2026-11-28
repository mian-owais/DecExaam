import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useWallet } from "../evm/wallet";
import { toHex } from "../evm/encoding";
import { isLocalDev } from "../localDev";
import Icon from "../components/Icon";
import QuestionEditor, { Draft, newDraft } from "../components/QuestionEditor";
import AiQuestionPanel from "../components/AiQuestionPanel";
import ImportQuestionsPanel from "../components/ImportQuestionsPanel";
import { useLog } from "../log";
import { saveAnswerKey } from "../answerKeyStore";
import { savePaperKey } from "../paperKeyStore";
import { saveRecentSession } from "../recentSession";
import { answerKeyBytes, answerKeyCommitment } from "../answerKey";

/** Mirrors `MAX_DURATION_SECONDS` in DecExam.sol (`type(uint16).max`). */
const MAX_DURATION_SECONDS = 65_535;

/**
 * How long after results are published a student can still contest them
 * before anyone may close their records. 7 days; the contract bounds it to
 * 1-180 days and lets the creator lengthen (never shorten) it later.
 */
const DISPUTE_WINDOW_SECONDS = 7 * 24 * 60 * 60;
import { encryptPaper } from "../paperCrypto";
import { storage } from "../storage";
import { describeError, examFor, parseAddress, sendTx, sessionIdFor, sha256 } from "../chain";
import { MAX_QUESTIONS, type Question, type QuestionType } from "../questionTypes";
import { totalOtherImageBytes, MAX_TOTAL_QUESTION_IMAGE_BYTES } from "../questionImage";
import { upsertTestListing } from "../testListingApi";
import { useEnsureTeacherSession } from "../teacherAuth";
import { useCreatorAuth } from "../creatorAuth";
import { recordTest } from "../creatorApi";
import { FREE_MAX_TESTS, FREE_MAX_MCQS } from "../pricingRules";

// Mirrors MAX_SESSION_NAME_LEN and MAX_SIGNERS in evm/contracts/DecExam.sol.
const MAX_SESSION_NAME_LEN = 80;
const MAX_SIGNERS = 5;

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
  const { address, signer } = useWallet();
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
      if (!signer || !address) throw new Error("connect a wallet first");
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

      // Validate the answer key before anything is uploaded or signed.
      //
      // `canonicalizeAnswerKeyEntry` refuses an index it cannot store in
      // one byte, and the case that matters is `-1`: the editor's own
      // "nothing selected" value, which used to truncate to 0xFF -- the
      // program's reserved "unanswered" sentinel. v2's
      // `reveal_answer_key` rejects that byte, so an unselected MCQ
      // would make the exam unscorable at reveal, after everyone had sat
      // it. Creation is the only point where it is still fixable.
      //
      // Checked here rather than at the commitment below so a doomed
      // paper fails before the upload and before a wallet prompt, and
      // `answerKeyBytes` names the offending question rather than failing
      // with a bare index.
      answerKeyBytes(
        drafts.map((d) => d.answerKey),
        drafts.map((d) => (d.question.type === "mcq" ? d.question.options.length : 2))
      );

      const signers = splitTokens(signersText).map((s) => {
        const parsed = parseAddress(s);
        if (!parsed) throw new Error(`not a valid wallet address: ${s}`);
        return parsed;
      });
      if (signers.length === 0) throw new Error("add at least one signer wallet address");
      if (signers.length > MAX_SIGNERS) throw new Error(`a test can have at most ${MAX_SIGNERS} signers`);
      if (new Set(signers.map((s) => s.toLowerCase())).size !== signers.length) {
        throw new Error("the same signer wallet is listed more than once");
      }
      if (threshold < 1 || threshold > signers.length) {
        throw new Error(`threshold must be between 1 and ${signers.length}`);
      }

      // The session id is derived from (creator, testId), so it is known
      // before the transaction is sent.
      const testId = BigInt(Date.now());
      const sessionId = sessionIdFor(address, testId);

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

      const salt = hexToBytes(saltHex);
      // The v2 commitment is over the flat one-byte-per-question key, not
      // v1's borsh table. `answerKeyBytes` already ran above (before the
      // upload), so this cannot throw on a bad index here.
      const commitment = await answerKeyCommitment(
        answerKeyBytes(
          drafts.map((d) => d.answerKey),
          drafts.map((d) => (d.question.type === "mcq" ? d.question.options.length : 2))
        ),
        salt
      );

      // v2 stores per-question timestamps as u16 seconds since start, so
      // an exam longer than this cannot record its last answers. The
      // program refuses it at init; refusing here is the same check
      // without a wallet prompt first.
      if (durationMinutes * 60 > MAX_DURATION_SECONDS) {
        throw new Error(
          `exam duration cannot exceed ${Math.floor(MAX_DURATION_SECONDS / 60)} minutes (18h 12m)`
        );
      }

      if (!startDateValid || !startDate) throw new Error("pick a valid scheduled start date and time");
      const startTime = Math.floor(startDate.getTime() / 1000);
      if (startTime <= Math.floor(Date.now() / 1000)) {
        throw new Error("scheduled start must be in the future");
      }

      // Both keys are stored under the session id BEFORE the transaction
      // is sent. They exist nowhere else, and a transaction can land after
      // this page has given up waiting for it (or been closed): a test
      // on-chain with its keys lost could never be unlocked or scored. An
      // entry for a transaction that never lands is inert.
      saveAnswerKey(
        sessionId,
        questions,
        drafts.map((d) => d.answerKey),
        salt
      );
      savePaperKey(sessionId, contentKey);

      setStatus("Waiting for wallet approval…");
      // The connected wallet is the test's authority and pays the gas;
      // there is no separate payer.
      await sendTx(
        () =>
          examFor(signer).initializeTestSession({
            testId,
            name: trimmedName,
            signers,
            threshold,
            // Reveal needs as many approvers as the unlock. A solo creator
            // (one signer) gets 1 and sees no change; with several signers
            // the answer key -- the most sensitive action -- is no longer a
            // single key's call. Capped at the signer count by the contract.
            revealThreshold: Math.min(threshold, signers.length),
            startTime,
            questionCount: drafts.length,
            durationSeconds: durationMinutes * 60,
            disputeWindowSeconds: DISPUTE_WINDOW_SECONDS,
            questionsContentHash: toHex(questionsContentHash),
            questionsUri,
            contentKeyCommitment: toHex(contentKeyCommitment),
            answerKeyCommitment: toHex(commitment),
          }),
        { onProgress: (p) => p.phase === "confirming" && setStatus("Confirming on-chain…") }
      );

      saveRecentSession(sessionId);
      log(`test initialized: ${sessionId}`);

      // Mandatory, unlike the listing publish below -- every test needs
      // this record regardless of tier, since it's what a free-tier
      // credit gets consumed against and what the free-tier student cap
      // (RegisterStudents.tsx, api/tests/[pda]/requests.ts) reads. Still
      // best-effort in the sense that the on-chain test already exists
      // either way -- failing here has nothing productive left to block.
      //
      // Skipped under local development, which has no /api backend at all
      // (see localDev.ts): the same goes for the listing below.
      if (!isLocalDev) {
        try {
          await ensureTeacherSession();
          await recordTest({ testPda: sessionId, mcqCount: drafts.length });
          if (tier === "free") await checkStatus().catch(() => {});
        } catch (err) {
          log(`error: test created, but recording its pricing tier failed -- ${describeError(err)}`);
        }
      }

      // Best-effort: the test itself already exists on-chain regardless of
      // whether this succeeds, so a failure here (e.g. no DB configured
      // yet) must never block navigation to the newly created test.
      // Unconditional now -- every test gets a listing, where this used to
      // run only when the creator ticked a box.
      if (!isLocalDev) {
        try {
          await ensureTeacherSession();
          await upsertTestListing(sessionId, {
            title: trimmedName,
            creatorOrgName: listOrgName.trim() || undefined,
            description: listDescription.trim() || undefined,
            // The checkbox that set this went with the Test listing details
            // card; true was its default, so listings keep the behaviour
            // they had rather than silently losing it.
            allowCancellation: true,
          });
        } catch (err) {
          log(`error: test created, but publishing its listing failed -- students can still be registered directly -- ${describeError(err)}`);
        }
      }

      navigate(`/session/${sessionId}`);
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
      setStatus(null);
    }
  };

  // --- Validation, derived rather than stored, so it can never go stale ---
  const signerTokens = splitTokens(signersText);
  const invalidSigners = signerTokens.filter((t) => parseAddress(t) === null);
  const signerCount = signerTokens.length;
  const thresholdValid = signerCount > 0 && threshold >= 1 && threshold <= signerCount;
  // The contract refuses more than MAX_SIGNERS and any repeated signer
  // (approvals are a bitmap, one bit per signer).
  const tooManySigners = signerCount > MAX_SIGNERS;
  const duplicateSigners =
    invalidSigners.length === 0 && new Set(signerTokens.map((t) => t.toLowerCase())).size !== signerCount;
  const securityReady =
    signerCount > 0 && invalidSigners.length === 0 && !tooManySigners && !duplicateSigners && thresholdValid;
  const nameValid = sessionName.trim().length > 0;
  const durationValid = Number.isFinite(durationMinutes) && durationMinutes >= 1;
  const canCreate = nameValid && securityReady && startDateValid && durationValid;

  return (
    <>
     <h2>Create test</h2>
      <section className="card">
        <header className="form-head">
         
        </header>

        <div className="form-section">
          <h3 className="form-section-title">Basic information</h3>
          <div className="reg-form-grid">
            <div className="reg-field">
              <label htmlFor="listing-org">Test creator / organization</label>
              <input id="listing-org" autoComplete="organization" value={listOrgName} onChange={(e) => setListOrgName(e.target.value)} placeholder="e.g. Springfield High School" />
            </div>
            <div className="reg-field">
              {/* Counter on the caption's line, not under the field. Below
                  it, it cost a 19px row plus the 6px lead-in to it, and
                  the whole 25px landed between this row and Description
                  -- it also made this field taller than the creator field
                  beside it, for a number nobody reads until they are near
                  the limit. */}
              <div className="field-head">
                <label htmlFor="test-name">
                  Test name<span className="required-mark" aria-hidden="true">*</span>
                </label>
                <span className="hint field-counter">
                  {sessionName.length}/{MAX_SESSION_NAME_LEN}
                </span>
              </div>
              {/* A textarea, not an input, because a test name runs to 80
                  characters and an input cannot wrap -- the end of a long
                  name scrolled out of sight while typing it. Newlines are
                  stripped on the way in: the name is a single-line
                  on-chain string, and pasting a multi-line title should
                  not smuggle one in. */}
              <textarea
                id="test-name"
                className="test-name-input"
                rows={1}
                required
                value={sessionName}
                onChange={(e) => setSessionName(e.target.value.replace(/[\r\n]+/g, " "))}
                placeholder="e.g. Grade 10 Midterm \u2014 Physics"
                maxLength={MAX_SESSION_NAME_LEN}
              />
            </div>
            <div className="reg-field span-2">
              <label htmlFor="listing-description">Description</label>
              <textarea id="listing-description" value={listDescription} onChange={(e) => setListDescription(e.target.value)} />
            </div>
          </div>
        </div>

        {/* Security and Schedule share a row above 1100px -- two short
            groups of two fields each, which stacked cost both their
            heights plus a separator between them. See .form-section-pair;
            the fields inside keep their present width because the inner
            grid drops to one column there. */}
        <div className="form-section-pair">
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
                placeholder="paste one or more wallet addresses (0x...) -- separate them with a space, comma or new line"
                aria-invalid={invalidSigners.length > 0 || tooManySigners || duplicateSigners}
              />
              {invalidSigners.length > 0 && (
                <span className="reg-field-error" role="alert">
                  Not a valid wallet address: {invalidSigners.slice(0, 2).join(", ")}
                  {invalidSigners.length > 2 ? ` and ${invalidSigners.length - 2} more` : ""}
                </span>
              )}
              {tooManySigners && (
                <span className="reg-field-error" role="alert">
                  A test can have at most {MAX_SIGNERS} signers.
                </span>
              )}
              {duplicateSigners && (
                <span className="reg-field-error" role="alert">
                  The same wallet address is listed more than once.
                </span>
              )}
              {signerCount > 0 && invalidSigners.length === 0 && !tooManySigners && !duplicateSigners && (
                <span className="hint">
                  {signerCount} separate {signerCount === 1 ? "signer" : "signers"}
                </span>
              )}
            </div>

            {/* The button and the threshold it feeds share a row under
                the signers field. See .signers-action-row -- the button
                carries no caption, so it is offset to start on the
                threshold input's line rather than level with its label. */}
            <div className="signers-action-row">
              <button
                type="button"
                className="btn-secondary"
                disabled={!address}
                onClick={() =>
                  setSignersText((t) => (address ? `${t}${t.trim() ? "\n" : ""}${address}` : t))
                }
              >
                + Add my wallet
              </button>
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
                  aria-invalid={signerCount > 0 && !thresholdValid}
                />
                <span className="input-suffix-text">of {signerCount || 1} signers</span>
              </div>
              {signerCount > 0 && !thresholdValid && (
                <span className="reg-field-error" role="alert">
                  Must be between 1 and {signerCount}.
                </span>
              )}
            </div>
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
              {!durationValid && (
                <span className="reg-field-error" role="alert">
                  Must be at least 1 minute.
                </span>
              )}
            </div>
          </div>
        </div>
        </div>
      </section>

      {/* The heading covers both ways of getting questions in -- importing
          a bank and generating with AI -- so it sits above the pair of
          them rather than between. */}
      <h2>Questions</h2>
      <ImportQuestionsPanel existingCount={drafts.length} onImported={(gen) => setDrafts((ds) => [...ds, ...gen])} />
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
      <section className="card">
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
              disabled={busy || !address || !canCreate}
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
        {status && <p className="hint">This can take a few seconds on a slow connection.</p>}
      </section>
    </>
  );
}
