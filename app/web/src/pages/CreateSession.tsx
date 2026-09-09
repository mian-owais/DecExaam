import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { useAnchorWallet, useWallet } from "@solana/wallet-adapter-react";
import QuestionEditor, { Draft, newDraft } from "../components/QuestionEditor";
import AiQuestionPanel from "../components/AiQuestionPanel";
import { useLog } from "../log";
import { saveAnswerKey } from "../answerKeyStore";
import { savePaperKey } from "../paperKeyStore";
import { saveRecentSession } from "../recentSession";
import { answerKeyCommitment, canonicalizeAnswerKeyEntry, computeAnswerByteCap } from "../answerKey";
import { encryptPaper } from "../paperCrypto";
import { storage } from "../storage";
import { describeError, programFor, sha256, testSessionPda } from "../solana";
import { MAX_QUESTIONS, type Question, type QuestionType } from "../questionTypes";
import { upsertTestListing } from "../testListingApi";
import { useEnsureTeacherSession } from "../teacherAuth";
import { useCreatorAuth } from "../creatorAuth";
import { recordTest } from "../creatorApi";
import {
  FREE_MAX_TESTS,
  FREE_MAX_MCQS,
  FREE_MAX_STUDENTS,
  STANDARD_MAX_MCQS,
  STANDARD_PRICE,
  EXTENDED_PRICE,
  type Tier,
} from "../pricingRules";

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
  const [saltHex, setSaltHex] = useState(() => randomHex(32));
  const [drafts, setDrafts] = useState<Draft[]>([newDraft("mcq")]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const ensureTeacherSession = useEnsureTeacherSession();
  // RequireApprovedCreator (App.tsx) has already run checkStatus() before
  // this component ever mounts -- freeTestsUsed is already in context by
  // the time this renders, no extra fetch or signature prompt needed
  // just to read it here.
  const { freeTestsUsed, checkStatus } = useCreatorAuth();
  // Free first: the friendliest default for a test that currently fits
  // it. An explicit, sticky choice, not silently re-derived as drafts
  // change -- if it stops fitting (see freeFitsMcqCount below), the
  // selector shows why rather than quietly switching the choice under
  // the creator without them noticing a free credit was or wasn't spent.
  const [tier, setTier] = useState<Tier>("free");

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
  // Extended never has a count-based disabled state -- only Free and
  // Standard can stop fitting the current draft list.
  const freeFitsMcqCount = drafts.length <= FREE_MAX_MCQS;
  const freeTestsRemaining = Math.max(0, FREE_MAX_TESTS - freeTestsUsed);
  const freeAvailable = freeFitsMcqCount && freeTestsRemaining > 0;
  const standardFitsMcqCount = drafts.length <= STANDARD_MAX_MCQS;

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

      // Checked here, before a wallet signature is ever prompted for --
      // a doomed free-tier submission should fail instantly, not after
      // someone's already approved a transaction for it.
      if (tier === "free") {
        if (!freeFitsMcqCount) throw new Error(`Free tier supports up to ${FREE_MAX_MCQS} MCQs -- this test has ${drafts.length}. Pick Standard or Extended, or remove some questions.`);
        if (freeTestsRemaining <= 0) throw new Error("You have used all 4 free tests. Upgrade to Standard or Extended to continue creating tests.");
      } else if (tier === "standard" && !standardFitsMcqCount) {
        throw new Error(`Standard supports up to ${STANDARD_MAX_MCQS} MCQs -- this test has ${drafts.length}. Pick Extended instead.`);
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
        await recordTest({ testPda: pda.toBase58(), mcqCount: drafts.length, tier });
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

  return (
    <>
      <section className="card">
        <h2>Create test</h2>
        <p className="hint">Your connected wallet becomes the authority once this succeeds.</p>
        <label>
          Test name
          <input
            value={sessionName}
            onChange={(e) => setSessionName(e.target.value)}
            placeholder="e.g. Grade 10 Midterm -- Physics"
            maxLength={MAX_SESSION_NAME_LEN}
          />
        </label>
        <p className="hint">Shown to students picking a test to join, instead of a raw pubkey.</p>
        <label>
          Signer pubkeys (space/comma/newline separated)
          <textarea
            rows={3}
            value={signersText}
            onChange={(e) => setSignersText(e.target.value)}
            placeholder="paste one or more Solana pubkeys"
          />
        </label>
        <button
          type="button"
          disabled={!publicKey}
          onClick={() =>
            setSignersText((t) => (publicKey ? `${t}${t.trim() ? "\n" : ""}${publicKey.toBase58()}` : t))
          }
        >
          + add my wallet as a signer
        </button>
        <label>
          Threshold (of {splitTokens(signersText).length || 1} signers)
          <input type="number" min={1} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} />
        </label>
        <label>
          Scheduled start
          <input
            type="datetime-local"
            value={startDateTime}
            min={toDatetimeLocalValue(new Date())}
            onChange={(e) => setStartDateTime(e.target.value)}
          />
        </label>
        <p className="hint">
          {startDateValid && startDate
            ? `Exam opens ${startDate.toLocaleString(undefined, DATE_PREVIEW_FORMAT)}`
            : "pick a valid date and time"}
        </p>
        <label>
          Exam duration (minutes)
          <input
            type="number"
            min={1}
            value={durationMinutes}
            onChange={(e) => setDurationMinutes(Number(e.target.value))}
          />
        </label>
        <label>
          Salt (hex)
          <div className="row">
            <input value={saltHex} onChange={(e) => setSaltHex(e.target.value)} />
            <button type="button" onClick={() => setSaltHex(randomHex(32))}>
              new
            </button>
          </div>
        </label>
      </section>

      <section className="card">
        <h2>Pricing tier</h2>
        <p className="hint">
          Enforced on this test's question count now, and on its student count once you start registering --
          see each option below for its own limits.
        </p>
        <div className="reg-form-grid">
          <label className="reg-field" style={{ opacity: freeAvailable ? 1 : 0.6 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input type="radio" name="tier" checked={tier === "free"} disabled={!freeAvailable} onChange={() => setTier("free")} />
              Free -- Rs. 0
            </span>
            <span className="hint">
              Up to {FREE_MAX_MCQS} MCQs &middot; up to {FREE_MAX_STUDENTS} students
              {!freeFitsMcqCount
                ? ` -- doesn't fit this test's ${drafts.length} questions`
                : freeTestsRemaining <= 0
                  ? " -- you've used all 4 free tests"
                  : ` -- ${freeTestsRemaining} of ${FREE_MAX_TESTS} free tests remaining`}
            </span>
          </label>
          <label className="reg-field" style={{ opacity: standardFitsMcqCount ? 1 : 0.6 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input type="radio" name="tier" checked={tier === "standard"} disabled={!standardFitsMcqCount} onChange={() => setTier("standard")} />
              Standard -- Rs. {STANDARD_PRICE} / student
            </span>
            <span className="hint">
              Up to {STANDARD_MAX_MCQS} MCQs &middot; any number of students
              {!standardFitsMcqCount && ` -- doesn't fit this test's ${drafts.length} questions`}
            </span>
          </label>
          <label className="reg-field">
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input type="radio" name="tier" checked={tier === "extended"} onChange={() => setTier("extended")} />
              Extended -- Rs. {EXTENDED_PRICE} / student
            </span>
            <span className="hint">Up to {MAX_QUESTIONS} MCQs &middot; any number of students</span>
          </label>
        </div>
        {tier === "free" && !freeAvailable && (
          <p className="hint error">
            {!freeFitsMcqCount
              ? `Free tier supports up to ${FREE_MAX_MCQS} MCQs. Pick Standard or Extended above, or remove some questions.`
              : "You have used all 4 free tests."}{" "}
            <Link to="/pricing">View paid plans</Link>.
          </p>
        )}
      </section>

      <section className="card">
        <h2>Test listing details</h2>
        <p className="hint">
          Optional -- fill this in to let students browse and request to join this test themselves from their
          student dashboard, alongside directly registering them yourself. Registration stays open until the
          scheduled start above, then closes automatically.
        </p>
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

      <h2>Questions</h2>
      <AiQuestionPanel existingCount={drafts.length} onGenerated={(gen) => setDrafts((ds) => [...ds, ...gen])} />
      {drafts.length > 0 && (
        <div className="row wrap" style={{ marginBottom: 10 }}>
          <button type="button" disabled={selected.size === 0} onClick={removeSelected}>
            Remove selected ({selected.size})
          </button>
        </div>
      )}
      {drafts.map((draft, i) => (
        <QuestionEditor
          key={i}
          index={i}
          draft={draft}
          onChange={(d) => updateDraft(i, d)}
          onRemove={() => removeDraft(i)}
          selected={selected.has(i)}
          onToggleSelect={() => toggleSelected(i)}
        />
      ))}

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
          <button disabled={busy || !publicKey || !startDateValid || !sessionName.trim()} onClick={handleInitialize}>
            {status ?? "Initialize test"}
          </button>
        </div>
        {status && <p className="hint">This can take a few seconds on a slow connection.</p>}
      </section>
    </>
  );
}
