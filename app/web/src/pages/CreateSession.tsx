import { useState } from "react";
import { useNavigate } from "react-router-dom";
import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { useAnchorWallet, useWallet } from "@solana/wallet-adapter-react";
import QuestionEditor, { Draft, newDraft } from "../components/QuestionEditor";
import AiQuestionPanel from "../components/AiQuestionPanel";
import { useLog } from "../log";
import { saveAnswerKey } from "../answerKeyStore";
import { savePaperKey } from "../paperKeyStore";
import { saveRecentSession } from "../recentSession";
import { answerKeyCommitment, canonicalizeAnswerKeyEntry } from "../answerKey";
import { encryptPaper } from "../paperCrypto";
import { storage } from "../storage";
import { describeError, programFor, sha256, testSessionPda } from "../solana";
import { MAX_QUESTIONS, type Question, type QuestionType } from "../questionTypes";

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
    case "blank":
      if (draft.answerKey.type !== "blank" || draft.answerKey.accepted.every((s) => !s.trim())) {
        throw new Error(`${label}: needs at least one accepted answer`);
      }
      break;
    case "matching": {
      const left = draft.question.left.map((s) => s.trim()).filter(Boolean);
      const right = draft.question.right.map((s) => s.trim()).filter(Boolean);
      if (left.length < 2 || right.length < 2) {
        throw new Error(`${label}: needs at least 2 left and 2 right items`);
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

  const [sessionName, setSessionName] = useState("");
  const [signersText, setSignersText] = useState("");
  const [threshold, setThreshold] = useState(1);
  const [durationMinutes, setDurationMinutes] = useState(30);
  const [startDateTime, setStartDateTime] = useState(() => toDatetimeLocalValue(new Date(Date.now() + 5 * 60 * 1000)));
  const [saltHex, setSaltHex] = useState(() => randomHex(32));
  const [registrationSecret, setRegistrationSecret] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([newDraft("mcq")]);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  const startDate = startDateTime ? new Date(startDateTime) : null;
  const startDateValid = !!startDate && !Number.isNaN(startDate.getTime());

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
      if (!trimmedName) throw new Error("give this session a name");
      if (trimmedName.length > MAX_SESSION_NAME_LEN) {
        throw new Error(`session name exceeds ${MAX_SESSION_NAME_LEN} characters`);
      }
      if (drafts.length === 0) throw new Error("add at least one question");
      if (drafts.length > MAX_QUESTIONS) throw new Error(`too many questions -- max is ${MAX_QUESTIONS}`);
      drafts.forEach((d, i) => validateDraft(i, d));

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
      const questionsContentHash = await sha256(paperBytes);
      const { key: contentKey, ciphertext } = await encryptPaper(paperBytes);
      const { uri: questionsUri } = await storage.put(ciphertext);
      const contentKeyCommitment = await sha256(contentKey);

      const table = drafts.map((d) => canonicalizeAnswerKeyEntry(d.answerKey));
      const salt = hexToBytes(saltHex);
      const commitment = await answerKeyCommitment(table, salt);

      // A blank secret means "no secret required" -- represented on-chain
      // by the all-zero commitment, since sha256("") is itself a valid
      // (non-zero) hash and can't double as that sentinel.
      const trimmedSecret = registrationSecret.trim();
      const registrationSecretHash = trimmedSecret
        ? await sha256(new TextEncoder().encode(trimmedSecret))
        : new Uint8Array(32);

      if (!startDateValid || !startDate) throw new Error("pick a valid scheduled start date and time");
      const startTime = Math.floor(startDate.getTime() / 1000);
      if (startTime <= Math.floor(Date.now() / 1000)) {
        throw new Error("scheduled start must be in the future");
      }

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
          Array.from(registrationSecretHash)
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
      log(`test session initialized: ${pda.toBase58()}`);
      navigate(`/session/${pda.toBase58()}`);
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="card">
        <h2>Create test session</h2>
        <p className="hint">Your connected wallet becomes the authority once this succeeds.</p>
        <label>
          Session name
          <input
            value={sessionName}
            onChange={(e) => setSessionName(e.target.value)}
            placeholder="e.g. Grade 10 Midterm -- Physics"
            maxLength={MAX_SESSION_NAME_LEN}
          />
        </label>
        <p className="hint">Shown to students picking a session to join, instead of a raw pubkey.</p>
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
        <label>
          Registration secret (optional)
          <input
            value={registrationSecret}
            onChange={(e) => setRegistrationSecret(e.target.value)}
            placeholder="leave blank to allow anyone to register"
          />
        </label>
        <p className="hint">
          Share this with your class out-of-band (email, announcement, printed slip). Only students who enter it
          can self-register for this session -- it stops random/opportunistic registration, not a determined
          attacker: once someone registers, the secret is visible on-chain to anyone who looks.
        </p>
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

      <section className="card">
        <div className="row wrap">
          <button type="button" onClick={() => addDraft("mcq")}>
            + Multiple choice
          </button>
          <button type="button" onClick={() => addDraft("trueFalse")}>
            + True/False
          </button>
          <button type="button" onClick={() => addDraft("blank")}>
            + Fill in the blank
          </button>
          <button type="button" onClick={() => addDraft("matching")}>
            + Matching
          </button>
        </div>
      </section>

      <section className="card">
        <button disabled={busy || !publicKey || !startDateValid || !sessionName.trim()} onClick={handleInitialize}>
          Initialize session
        </button>
      </section>
    </>
  );
}
