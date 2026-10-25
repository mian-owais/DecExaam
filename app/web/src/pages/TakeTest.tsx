import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { fetchRollLabels, resolveRollInput } from "../rollLabels";
import { normalizeStudentName } from "../studentName";
import type { Program } from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { Decexam } from "../idl/decexam";
import type { TestSessionAccount } from "../hooks";
import AnswerInput from "../components/AnswerInput";
import Badge from "../components/Badge";
import Modal from "../components/Modal";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { useLocalClock, useTestSessionState } from "../hooks";
import { useLog } from "../log";
import { bytesEqual, canonicalizeAnswer, decodeAnswer } from "../answerKey";
import { decryptPaper } from "../paperCrypto";
import {
  anchorErrorCode,
  connection,
  describeError,
  PRIORITY_FLOOR_STUDENT,
  sendInBatches,
  sha256,
  statusLabel,
  submissionPda,
} from "../solana";
import { storage } from "../storage";
import { ensureStudentFunded, programForStudent, sweepUnusedFunds, walletForStudent } from "../studentIdentity";
import {
  fetchRegistrationOrThrow,
  listRegistrations,
  resolveStudentLogin,
  type StudentRegistrationAccount,
} from "../rollNumber";
import { emptyRawAnswer, MAX_QUESTIONS, Question, RawAnswer } from "../questionTypes";
import { useOnlineStatus } from "../useOnlineStatus";
import { clearExamAnswers, loadExamAnswers, saveExamAnswer } from "../examAnswerStore";
import {
  clearPendingSubmission,
  loadPendingSubmission,
  markPendingSubmission,
  type PendingSubmissionReason,
} from "../examSubmissionStore";
import { submittedAnswerFor } from "../sessionShape";
import { LEGACY_SESSION_MESSAGE } from "../accountDecode";
import { deriveStudentKeypair } from "../studentKeypair";
import { formatExamCode, isValidExamCode, normalizeExamCode } from "../examCode";
import { consumeExamCodeFragment, parseExamCodeLink } from "../examCodeLink";
import { decodeQrFromImage } from "../qrDecode";

/**
 * Builds the `submit_answers_v2` call, in one place because it is needed at
 * both the single-answer save and the batched flush and the two must never
 * drift.
 *
 * The answer is a single `u8`; clearing an answer is the reserved byte
 * `0xFF`, which is what `canonicalizeAnswer` produces for the UI's "nothing
 * selected" value. There is no `system_program` account: the submission
 * already exists (the sponsor created it at registration) and the student's
 * wallet only ever pays fees.
 */
function submitAnswersBuilder(
  program: Program<Decexam>,
  sessionPda: PublicKey,
  candidate: PublicKey,
  entries: { index: number; bytes: Uint8Array }[]
) {
  return program.methods
    .submitAnswersV2(entries.map(({ index, bytes }) => ({ questionIndex: index, answer: bytes[0] })))
    .accounts({ candidate, testSession: sessionPda });
}

function parseRoll(value: string): number | null {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * `alwaysHours` forces the h:mm:ss form even under an hour. The live exam
 * timer omits a leading "0:" because the student can see the clock ticking
 * and knows roughly how long the paper is -- but "Starts in 10:05", for a
 * test that could genuinely be hours away, reads just as easily as ten
 * hours as it does ten minutes. That one gets the unambiguous form.
 */
function formatClock(totalSeconds: number, alwaysHours = false): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 || alwaysHours ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/**
 * A website cannot actually lock a device into one app/tab -- that's a
 * browser/OS security boundary, not something JavaScript can override (no
 * page should be able to trap a visitor). This is the honest version of
 * that ask: request fullscreen as a strong nudge (skipped gracefully
 * where unsupported, e.g. iOS Safari, rather than blocking the test),
 * detect -- not prevent -- leaving it or switching tabs/apps, and give
 * that detection a real consequence by auto-submitting after too many.
 */
const MAX_INTEGRITY_VIOLATIONS = 3;

/**
 * Upper bound on answers per transaction, deliberately set high enough not
 * to bind.
 *
 * `sendInBatches` defaults this to 10, which is what made a full exam cost
 * a student real money. The packer it feeds (`packAtomsIntoChunks` in
 * solana.ts) already measures each candidate transaction's true serialized
 * size against `MAX_TX_BYTES`, so this number is only a ceiling on top of
 * that -- and at 10 the ceiling, not the size limit, was deciding. A
 * 120-answer flush became 12 chunks, which crosses
 * `DURABLE_NONCE_CHUNK_THRESHOLD` (8) in sendBatch and makes the student's
 * own keypair front a pool of durable nonce accounts: ~0.0338 SOL of rent
 * that `sweepUnusedFunds` cannot reclaim, dwarfing the ~0.0006 SOL of fees
 * the batching was saving. See the budget note in fundingConfig.ts, which
 * records a 100-question submission failing live on exactly this.
 *
 * `submitAnswer` is unusually cheap to pack: 4 accounts, identical for
 * every instruction in the batch (so they dedupe into one account list),
 * and a handful of bytes of data. Letting the size measurement decide is
 * both correct and far more aggressive than any count picked by hand.
 *
 * MAX_QUESTIONS because that is the most answers that can exist -- past
 * it, this stops being a bound at all.
 */
const ANSWER_FLUSH_BATCH_SIZE = MAX_QUESTIONS;

/**
 * Autosave cadence. Both of these buy durability with transaction fees, so
 * they are picked against that arithmetic rather than by feel.
 *
 * The threshold is the primary trigger; the interval is the safety net for
 * a student answering too slowly to reach it. A timer alone would be the
 * wrong primary: at 60s, a candidate answering steadily for two hours
 * would flush ~120 times, which is the per-question cost this whole change
 * exists to remove.
 *
 * Worst case for a full 120-question paper is roughly 12 flushes (one per
 * 10 answers), each one transaction, so ~0.00006 SOL of fees. That is
 * against a single end-of-exam flush at ~0.000015 SOL -- four times the
 * fees, and still three orders of magnitude below the ~0.0338 SOL of nonce
 * rent removed by ANSWER_FLUSH_BATCH_SIZE above. The unsaved window in
 * exchange is at most 10 answers or 2 minutes.
 */
const AUTOSAVE_DIRTY_THRESHOLD = 10;
const AUTOSAVE_INTERVAL_MS = 120_000;

export default function TakeTest() {
  const { pda } = useParams<{ pda: string }>();
  const [searchParams] = useSearchParams();
  const sessionPda = useMemo(() => {
    try {
      return pda ? new PublicKey(pda) : null;
    } catch {
      return null;
    }
  }, [pda]);

  const { log } = useLog();
  // `?roll=N` (set by the teacher's roster links in RegisterStudents.tsx,
  // TakerLogin.tsx's multi-session picker, or a student's own dashboard once
  // their self-service join request is approved -- see StudentDashboard.tsx)
  // skips the name/roll login below entirely, going straight to that roll
  // number's exam. A student arriving with no query param starts at
  // `activeRoll === null` and has to log in below instead.
  const [activeRoll, setActiveRoll] = useState<number | null>(() => parseRoll(searchParams.get("roll") ?? ""));
  const [nameInput, setNameInput] = useState("");
  const [rollInput, setRollInput] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [registration, setRegistration] = useState<StudentRegistrationAccount | null>(null);
  const [studentKeypair, setStudentKeypair] = useState<Keypair | null>(null);
  /**
   * The v2 exam code, normalized. Null until supplied.
   *
   * Seeded from the URL fragment on mount, which is how a scanned slip
   * arrives (examCodeLink.ts). `consumeExamCodeFragment` strips it from
   * the address bar as it reads it, so the credential does not sit in the
   * history of what is often a shared classroom device -- it never
   * reached a server, since browsers do not transmit fragments.
   */
  const [examCode, setExamCode] = useState<string | null>(() => consumeExamCodeFragment());
  const [codeInput, setCodeInput] = useState("");
  const [scanningCode, setScanningCode] = useState(false);
  /**
   * Set when a well-formed code derives a wallet this session knows
   * nothing about -- i.e. the code is wrong, not malformed.
   *
   * Worth distinguishing. A wrong code is not a validation error: it
   * passes every format check and derives a perfectly good keypair, just
   * one that owns nothing here. Without this the student would reach the
   * exam UI, see "ready", and have every transaction fail for no visible
   * reason.
   */
  const [codeRejected, setCodeRejected] = useState(false);
  // Distinct from "checked, and genuinely not registered" -- a network
  // failure while checking must never render the same "not registered"
  // message a real absence would, or a genuinely-offline student reading
  // it would reasonably conclude they need their teacher's help when they
  // just need their connection back. See fetchRegistrationOrThrow's own
  // doc comment for why this needs a separate function from the one
  // ResultsPage.tsx/CertificatePage.tsx already depend on.
  const [registrationCheckFailed, setRegistrationCheckFailed] = useState(false);
  const onlineStatus = useOnlineStatus();

  /**
   * A student never learns their own roll number -- only their name and
   * roll number, same as what the teacher registered them under.
   * `resolveStudentLogin` checks the name on that roll number and the
   * case-insensitive name check as a second factor.
   */
  /**
   * Accepts a typed or pasted exam code.
   *
   * Normalized before validation so the hyphenated form the slip prints,
   * lowercase, stray spaces and an `O` read as `0` all work -- the
   * transcription cases that matter when someone is reading a photocopy.
   */
  const applyCode = (raw: string): boolean => {
    const normalized = normalizeExamCode(raw);
    if (!isValidExamCode(normalized)) {
      setLoginError(
        "That exam code doesn't look right -- it's 16 characters, printed on your slip. " +
          "Check for a missing character, or scan the QR code instead."
      );
      return false;
    }
    setLoginError(null);
    setExamCode(normalized);
    return true;
  };

  /**
   * Reads the code out of a photo of the slip's QR.
   *
   * The code is 80 bits precisely because it can be brute-forced offline,
   * which makes it too long to type reliably -- so scanning is the
   * intended path and typing the fallback. Reuses the same decoder
   * CertificatePage uses for certificate QRs.
   *
   * The QR encodes a full URL with the code in its fragment, so this
   * accepts either that link or a bare code: a student might photograph
   * the slip here, or have followed the link and landed with the fragment
   * already consumed.
   */
  const handleScanCode = async (file: File) => {
    setScanningCode(true);
    setLoginError(null);
    try {
      const text = await decodeQrFromImage(file);
      if (!text) {
        setLoginError("Couldn't read a QR code in that image. Try a sharper photo, or type the code instead.");
        return;
      }
      const fromLink = parseExamCodeLink(text);
      if (fromLink) {
        setExamCode(fromLink.code);
        setRollInput((current) => current || fromLink.roll);
        return;
      }
      applyCode(text);
    } catch {
      setLoginError("Couldn't read that image. Try a sharper photo, or type the code instead.");
    } finally {
      setScanningCode(false);
    }
  };

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionPda) return;
    const name = nameInput.trim();
    const typedRoll = rollInput.trim();
    if (!name || !typedRoll) {
      log("error: enter your name and roll number");
      return;
    }
    // Validated before any lookup: a bad code is the student's to fix, and
    // reporting it immediately beats resolving a roll number first and
    // then failing with something that reads like "not registered".
    {
      const typedCode = codeInput.trim();
      if (!typedCode && examCode === null) {
        setLoginError("Enter the exam code from your slip, or scan its QR code.");
        return;
      }
      if (typedCode && !applyCode(typedCode)) return;
    }
    setChecking(true);
    setLoginError(null);
    try {
      // A candidate types the roll number as it was shown to them, which
      // may be a creator-chosen label ("9A-07") rather than the on-chain
      // integer -- resolveRollInput maps either onto the real one.
      let labels: Awaited<ReturnType<typeof fetchRollLabels>> | null = null;
      let labelsUnavailable = false;
      try {
        labels = await fetchRollLabels(sessionPda);
      } catch {
        labelsUnavailable = true;
      }
      const resolved = resolveRollInput(typedRoll, labels);

      if (resolved !== null) {
        const outcome = await resolveStudentLogin(sessionPda, name, resolved);
        if (outcome.ok) {
          setActiveRoll(outcome.rollNumber);
          return;
        }
        if (outcome.reason === "name-mismatch") {
          setLoginError(
            `Roll number "${typedRoll}" is registered to "${outcome.registeredName}", not "${name}". Check the ` +
              `spelling of your name, or ask your teacher which roll number is yours.`
          );
          return;
        }
        // Fall through: the roll resolved but nothing is registered there,
        // which is the same dead end as it not resolving at all.
      }

      // The roll number didn't get us there. Rather than refuse, look the
      // candidate up by name against this session's roster, read straight
      // from the chain.
      //
      // This exists because the roll number is the fragile half. It only
      // becomes a number via the label map, an off-chain fetch that can be
      // stale, empty or unreachable -- and every one of those failures
      // used to read to the candidate as "you aren't registered", while
      // their registration sat on-chain the whole time. The name is the
      // part they actually know, and within one session it is very nearly
      // always unique. It is no weaker as identification: a name and a
      // roll number are both printed on the class result sheet, and it is
      // the invigilator in the room who establishes who is sitting there.
      const roster = await listRegistrations(sessionPda);
      const sameName = roster.filter((r) => normalizeStudentName(r.name) === normalizeStudentName(name));

      if (sameName.length === 1) {
        log(`signed in by name -- roll number ${sameName[0].rollNumber}`, { silent: true });
        setActiveRoll(sameName[0].rollNumber);
        return;
      }
      if (sameName.length > 1) {
        setLoginError(
          `More than one student named "${name}" is registered for this test (roll numbers ` +
            `${sameName.map((r) => r.rollNumber).join(", ")}). Enter your exact roll number to continue.`
        );
        return;
      }
      if (labelsUnavailable) {
        setLoginError(
          "Couldn't look up roll numbers for this test just now. This is a connection problem, not your " +
            "name or roll number -- wait a moment and press Start again."
        );
        return;
      }
      setLoginError(
        `No one named "${name}" is registered for this test, and "${typedRoll}" isn't a roll number here. ` +
          `Check the spelling of your name, or ask your teacher to register you.`
      );
      return;
    } catch (err) {
      // Distinct from the credentials message above, and shown in the form
      // rather than only in the activity log -- which is collapsed by
      // default, so a failure here used to leave the candidate staring at
      // a button that did nothing.
      setLoginError(
        `Couldn't check your registration just now -- ${describeError(err)}. ` +
          `This is a connection problem, not your name or roll number. Wait a moment and press Start again.`
      );
      log(`error: ${describeError(err)}`);
    } finally {
      setChecking(false);
    }
  };

  // Declared before the derivation effect below, which waits for the
  // session read. The hook takes the candidate pubkey from state rather
  // than from that effect's result, so reading the session first costs
  // nothing.
  const program = useMemo(() => (studentKeypair ? programForStudent(studentKeypair) : null), [studentKeypair]);
  const {
    session,
    submission,
    now,
    refresh,
    // Needed by the autosave guard below: before the first poll returns,
    // `submission` is null for "not fetched yet" exactly as it is for "no
    // submission on chain", and collectUnsavedAnswers would call every
    // seeded local answer dirty and re-send answers already committed.
    loaded: submissionLoaded,
    legacy,
  } = useTestSessionState(sessionPda, studentKeypair?.publicKey ?? null);

  useEffect(() => {
    if (!sessionPda || activeRoll === null) {
      setRegistration(null);
      setStudentKeypair(null);
      setRegistrationCheckFailed(false);
      return;
    }
    // Wait for the session read before deriving anything.
    // `useTestSessionState` is called with a null candidate until a keypair
    // exists, so the session itself loads regardless. A legacy session
    // never arrives (it can't be decoded), so don't wait on one.
    if (!session) {
      setChecking(!legacy);
      return;
    }

    // The exam code is the credential: the roll number alone is public and
    // derives nothing.
    if (!examCode) {
      setChecking(false);
      setStudentKeypair(null);
      return;
    }

    let cancelled = false;
    setChecking(true);
    setRegistrationCheckFailed(false);
    setCodeRejected(false);
    Promise.all([
      fetchRegistrationOrThrow(sessionPda, activeRoll),
      deriveStudentKeypair(sessionPda, activeRoll, examCode),
    ])
      .then(async ([reg, kp]) => {
        if (cancelled) return;
        setRegistration(reg);

        // The derived identity is checkable: `register_student_v2`
        // pre-creates the submission at ["submission2", session,
        // candidate], so that account existing is exactly "this code
        // derives the registered student". A wrong code derives a
        // different, valid keypair whose submission was never created.
        if (reg) {
          const sub = await connection.getAccountInfo(submissionPda(sessionPda, kp.publicKey));
          if (cancelled) return;
          if (!sub) {
            setCodeRejected(true);
            setStudentKeypair(null);
            setExamCode(null);
            return;
          }
        }
        setStudentKeypair(reg ? kp : null);
      })
      .catch(() => {
        // A thrown (not "does not exist") error here means the fetch
        // itself failed -- almost always offline, sometimes a transient
        // RPC hiccup. Either way this is retried automatically the
        // moment `onlineStatus` flips back to "online" below, so this
        // effect doesn't need its own retry loop -- it only needs to not
        // report a false "not registered" in the meantime.
        if (!cancelled) setRegistrationCheckFailed(true);
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
    // Re-runs on every reconnect (onlineStatus flips to "online"), not
    // just when sessionPda/activeRoll change -- that's what turns a
    // failed check on page load while offline into an automatic retry
    // rather than a permanent false negative.
    // `examCode` and whether the session has loaded join the deps: nothing
    // can derive until the code arrives and the session read lands. Keyed
    // on `session !== null` rather than the whole object so a routine 6s
    // poll does not re-derive (PBKDF2 at 600k iterations is not free).
  }, [sessionPda, activeRoll, onlineStatus, log, session !== null, examCode, legacy]);


  // Smooth 1s countdown between the (once-a-minute) chain-clock syncs --
  // see useLocalClock.
  const localNow = useLocalClock(now);

  /**
   * Whether we still need an exam code: the credential that makes a roll
   * number insufficient to act as a student.
   *
   * Covers the `?roll=` deep link too, not just the login form -- arriving
   * with a roll number in the URL must still prompt for the code.
   */
  const needsExamCode = session !== null && examCode === null;

  // Mirrors examSubmissionStore's localStorage entry in React state --
  // the store itself isn't reactive, so the status indicator needs this
  // to know when a pending submission appears/clears without polling.
  const [pendingReason, setPendingReason] = useState<PendingSubmissionReason | null>(null);
  useEffect(() => {
    if (!sessionPda) return;
    setPendingReason(loadPendingSubmission(sessionPda)?.reason ?? null);
  }, [sessionPda]);

  const [funded, setFunded] = useState(false);
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [paperHashMismatch, setPaperHashMismatch] = useState(false);
  const [answers, setAnswers] = useState<RawAnswer[] | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  // Client-side only -- a personal reminder to revisit a question, never
  // sent anywhere (the program has no concept of "marked for review").
  const [marked, setMarked] = useState<Set<number>>(new Set());
  const [showReviewModal, setShowReviewModal] = useState(false);
  const initialized = useRef(false);
  const questionNavRef = useRef<HTMLDivElement>(null);

  // The nav is now a single scrollable row instead of a wrapping grid, so
  // jumping to a question (Skip, a saved answer advancing, or a click far
  // down the list) can leave the newly-current button scrolled out of
  // view -- bring it back into the visible strip each time it changes.
  useEffect(() => {
    questionNavRef.current
      ?.querySelector(".current")
      ?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [currentIndex]);

  useEffect(() => {
    if (!studentKeypair) return;
    setFunded(false);
    ensureStudentFunded(studentKeypair)
      .then(() => setFunded(true))
      .catch((err) => log(`error: could not fund your test -- ${describeError(err)}`));
  }, [studentKeypair, log]);

  useEffect(() => {
    if (!session?.contentKeyRevealed || questions || paperHashMismatch) return;
    storage
      .get(session.questionsUri)
      .then((ciphertext) => decryptPaper(ciphertext, new Uint8Array(session.questionsDecryptionKey)))
      .then(async (plaintext) => {
        const computed = await sha256(plaintext);
        if (!bytesEqual(computed, new Uint8Array(session.questionsContentHash))) {
          // Fails closed -- this page gates access to the exam itself, so a
          // mismatch (tampered ciphertext, wrong key) must block, not warn.
          setPaperHashMismatch(true);
          log("error: question paper failed integrity verification -- do not take this exam");
          return;
        }
        setQuestions(JSON.parse(new TextDecoder().decode(plaintext)) as Question[]);
      })
      .catch((err) => log(`error: failed to load question paper: ${describeError(err)}`));
  }, [session, questions, paperHashMismatch, log]);

  // Seeds each question from whichever of {last on-chain write, local
  // offline cache} is actually newer for THAT question -- not "local
  // always wins" or "chain always wins" for the whole record. A local
  // edit made after the last successful sync must survive a reload
  // during an outage; but comparing one scalar timestamp for the whole
  // answer set can't tell "Q5 was edited offline after the cache was
  // last written" apart from "Q3 was saved on-chain after that", when
  // both can be true for the same record at once. CandidateSubmission's
  // own per-question `timestamps` (elapsed seconds since start_time,
  // written by every submitAnswer call) is what makes a like-for-like
  // per-question comparison possible.
  useEffect(() => {
    if (!questions || initialized.current || !sessionPda || activeRoll === null) return;
    initialized.current = true;
    const local = loadExamAnswers(sessionPda, activeRoll);
    const startTimeMs = session ? session.startTime.toNumber() * 1000 : null;
    setAnswers(
      questions.map((q, i) => {
        const savedBytes = submission ? submittedAnswerFor(submission, i) : null;
        const chainAnswer = savedBytes ? decodeAnswer(q, savedBytes) : null;
        // timestamps[i] is a plain number (on-chain u32, see
        // CandidateSubmissionAccount's own doc comment in hooks.ts) --
        // not a BN, so no .toNumber() here. Calling it unconditionally
        // crashed this exact effect (whose whole job is recovering
        // answers after a reload) on every reload once at least one
        // answer had been saved on-chain.
        const chainUpdatedAtMs =
          chainAnswer && startTimeMs !== null && submission ? startTimeMs + submission.timestamps[i] * 1000 : null;
        const localAnswer = local?.answers[i] ?? null;
        const localUpdatedAtMs = local?.answerUpdatedAtMs[i] ?? null;
        if (localAnswer && (chainUpdatedAtMs === null || (localUpdatedAtMs ?? 0) > chainUpdatedAtMs)) {
          return localAnswer;
        }
        return chainAnswer ?? emptyRawAnswer(q);
      })
    );
  }, [questions, submission, session, sessionPda, activeRoll]);

  const startTimeNum = session ? session.startTime.toNumber() : null;
  const durationNum = session ? session.durationSeconds.toNumber() : null;
  const secondsUntilStart = startTimeNum !== null && localNow !== null ? startTimeNum - localNow : null;
  const secondsLeft =
    startTimeNum !== null && durationNum !== null && localNow !== null
      ? startTimeNum + durationNum - localNow
      : null;
  const examOver = secondsLeft !== null && secondsLeft <= 0;
  const locked = submission?.locked ?? false;
  // Whether the exam window itself is open, independent of fullscreen --
  // used for anything that must keep working even while the fullscreen gate
  // below is blocking answers (the countdown reminder, integrity-violation
  // detection): none of that should pause just because the student hasn't
  // clicked through the gate yet.
  const examActive = !!session?.isUnlocked && !locked && !examOver;

  // The five states requested, derived rather than tracked as their own
  // state -- each is fully determined by values already computed above,
  // so there's nothing to keep in sync separately. Priority order
  // matters: a locked (confirmed-on-chain) submission always wins over
  // whatever the connection happens to be doing at that instant, and a
  // pending submission takes priority over the generic answer-saving
  // indicator below it.
  const connectionStatus: { icon: string; label: string; tone: "success" | "warning" | "accent" } = locked
    ? { icon: "✅", label: "Submission synced", tone: "success" }
    : pendingReason !== null
      ? onlineStatus === "offline"
        ? { icon: "⚠️", label: "Submission pending -- waiting for connection", tone: "warning" }
        : { icon: "🔄", label: "Reconnecting -- syncing", tone: "accent" }
      : onlineStatus === "offline"
        ? { icon: "🟠", label: "Offline -- answers saved locally", tone: "warning" }
        : busy
          ? { icon: "🔄", label: "Syncing", tone: "accent" }
          : { icon: "🟢", label: "Online -- synced", tone: "success" };

  // The one notification this page still surfaces during an active test:
  // a single reminder to submit once time is genuinely running out, at the
  // same 60s mark that already turns the on-screen timer red (see
  // "exam-timer-danger" below) -- reusing that threshold instead of a new
  // one. Fires once (the ref guards against every subsequent 1s tick still
  // being <=60 re-triggering it), and never at all if the student submits
  // or the window closes first.
  const submitReminderShown = useRef(false);
  useEffect(() => {
    if (!examActive || secondsLeft === null) return;
    if (secondsLeft <= 60 && !submitReminderShown.current) {
      submitReminderShown.current = true;
      log("1 minute left -- submit your test now");
    }
  }, [examActive, secondsLeft, log]);

  // A real mutex, not just the `busy` display flag below -- `busy` is
  // React state (async, batched) and was never actually checked inside
  // flushUnsavedAnswers/handleSubmitTest themselves, so two of the (now)
  // six call paths that can trigger a save/submit -- manual "Save all",
  // manual submit, the integrity-violation auto-submit, the
  // deadline-reached watcher, and the two new reconnect-triggered paths
  // below -- could already run concurrently and independently resend the
  // same dirty answers. Harmless on-chain (submitAnswer upserts), but not
  // free: fundingConfig.ts sizes a student's entire funded wallet against
  // a worst-case "120 answers + 1 submit + 30% headroom" budget that
  // already assumes zero waste -- a flapping connection firing duplicate
  // auto-flushes could exhaust it mid-exam. A REF is checked synchronously
  // (unlike state), so this is a real guard, not a debounce.
  const opInProgress = useRef(false);
  const runExclusive = async (fn: () => Promise<void>) => {
    if (opInProgress.current) {
      log("info: already syncing -- please wait a moment", { silent: true });
      return;
    }
    opInProgress.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      opInProgress.current = false;
      setBusy(false);
    }
  };

  // Below reference sessionPda/studentKeypair before the component's own
  // "invalid session"/"no roll entered yet" early returns (further down)
  // would otherwise narrow them to non-null -- every hook in this
  // component must run unconditionally on every render (React's Rules of
  // Hooks), so hooks can't be declared after an early return. Each guard
  // clause re-establishes the same non-null narrowing locally instead.
  const handleSave = (index: number) =>
    runExclusive(async () => {
      if (!answers || !program || !studentKeypair || !sessionPda) return;
      const bytes = canonicalizeAnswer(answers[index]);
      // A one-entry batch. Saving a single answer is the same instruction
      // as saving a whole paper -- there is no per-question one any more.
      await submitAnswersBuilder(program, sessionPda, studentKeypair.publicKey, [{ index, bytes }]).rpc();
      // Silent: this fires once per saved answer, up to once per question --
      // routine confirmation, not something worth interrupting the screen
      // for. The "saved"/"unsaved changes" badge next to the button already
      // gives persistent (non-disappearing) feedback either way.
      log(`saved answer for question ${index + 1}`, { silent: true });
      // Re-read the submission now rather than waiting for the background
      // poll. The student just caused this change, so the "saved" badge
      // should reflect it immediately -- and it is precisely this that lets
      // that poll run at 30s instead of 6s (see SUBMISSION_POLL_INTERVAL_MS).
      refresh();
      if (questions && index < questions.length - 1) {
        setCurrentIndex(index + 1);
      }
    }).catch((err) => log(`error: ${describeError(err)}`));

  // Every answered-but-not-yet-on-chain question, compared against
  // `submission.answers` the same way the "unsaved changes" badge already
  // does -- so a "save one at a time" student flushing nothing new here
  // costs zero transactions, not a redundant re-save.
  const collectUnsavedAnswers = (): { index: number; bytes: Uint8Array }[] => {
    if (!answers) return [];
    const dirty: { index: number; bytes: Uint8Array }[] = [];
    answers.forEach((a, i) => {
      const bytes = canonicalizeAnswerSafe(a);
      if (bytes.length === 0) return;
      const saved = submission ? submittedAnswerFor(submission, i) : null;
      if (saved && bytesEqual(saved, bytes)) return;
      dirty.push({ index: i, bytes });
    });
    return dirty;
  };

  // Batches every unsaved answer into as few transactions as possible.
  // Note this does NOT go through runExclusive itself -- it's a plain
  // helper called BY every exclusive operation below (handleSaveAll,
  // attemptSubmit, the periodic flush), which already hold the mutex by
  // the time they call it.
  const flushUnsavedAnswers = async (): Promise<number> => {
    if (!program || !studentKeypair || !sessionPda) return 0;
    const dirty = collectUnsavedAnswers();
    if (dirty.length === 0) return 0;
    const wallet = walletForStudent(studentKeypair);
    // One instruction carries the whole paper: each entry is an index byte
    // and an answer byte, so even MAX_QUESTIONS of them is a few hundred
    // bytes, far under a transaction's limit.
    const instructions = [
      await submitAnswersBuilder(program, sessionPda, studentKeypair.publicKey, dirty).instruction(),
    ];
    await sendInBatches(wallet, instructions, ANSWER_FLUSH_BATCH_SIZE, undefined, PRIORITY_FLOOR_STUDENT);
    return dirty.length;
  };

  const handleSaveAll = () =>
    runExclusive(async () => {
      const count = await flushUnsavedAnswers();
      if (count > 0) refresh();
      log(
        count > 0
          ? `saved ${count} answer${count === 1 ? "" : "s"}`
          : "info: nothing to save -- every answered question is already saved",
        { silent: true }
      );
    }).catch((err) => log(`error: ${describeError(err)}`));

  // Pure local navigation -- no save, no on-chain write. Nothing typed but
  // unsaved is lost (it stays in `answers` state, same as clicking a number
  // in the question-nav grid does), so a student can leave a question
  // blank for now and come back to it later via either this or that grid.
  const handleSkip = () => {
    if (!questions) return;
    setCurrentIndex((i) => Math.min(i + 1, questions.length - 1));
  };

  /**
   * The one place submitTest is actually attempted, from ALL FOUR
   * triggers (manual button, integrity-violation auto-submit, the
   * deadline-reached watcher, and a reconnect retrying a previously-
   * queued attempt) -- each just calls this with a different `reason`,
   * used only for the local pending-submission record so the status UI
   * can say why a submission is pending.
   *
   * Deliberately does NOT bail out if `flushUnsavedAnswers` throws
   * `ExamWindowClosed` specifically: that means some stale, now-past-
   * deadline local edit was rejected -- expected exactly when this fires
   * right at/after the deadline or on a reconnect that arrives late.
   * Everything else already validly on-chain can still be safely locked,
   * so this proceeds to submitTest regardless. A prior version of this
   * logic (reusing the old handleSubmitTest verbatim for retries) bailed
   * out entirely on that same error, leaving a submission permanently
   * unlocked through no fault of the student's.
   *
   * The submitTest result is classified by error TYPE, not just success/
   * failure, via solana.ts's anchorErrorCode:
   *  - AlreadyLocked -> treated as success (an earlier attempt already
   *    landed -- exactly "reconnect after an offline submission that
   *    secretly already went through").
   *  - any other AnchorError (e.g. SessionNotUnlocked, if a teacher ended
   *    the exam while this was queued) -> permanent failure, surfaced
   *    and never retried -- retrying it forever would show "pending"
   *    indefinitely for something that can never succeed.
   *  - anything else (no error code) -> a real network failure; the
   *    pending marker is kept so the next reconnect tries again.
   */
  const attemptSubmit = async (reason: PendingSubmissionReason) => {
    if (!program || !studentKeypair || !sessionPda) return;
    // Wrap the store writes so the status UI's React state (pendingReason,
    // which the localStorage-backed store itself can't push updates for)
    // never drifts from what's actually persisted.
    const markPending = () => {
      markPendingSubmission(sessionPda, reason);
      setPendingReason(reason);
    };
    const clearPending = () => {
      clearPendingSubmission(sessionPda);
      setPendingReason(null);
    };
    try {
      await flushUnsavedAnswers();
    } catch (err) {
      const code = anchorErrorCode(err);
      if (code !== "ExamWindowClosed") {
        if (!code) markPending();
        log(`error: ${describeError(err)}`);
        return;
      }
      // else: fall through to attempt the lock anyway -- see doc comment.
    }
    try {
      // No system_program: the submission was created at registration, so
      // locking allocates nothing.
      await program.methods
        .submitTestV2()
        .accounts({ candidate: studentKeypair.publicKey, testSession: sessionPda })
        .rpc();
      clearPending();
      clearExamAnswers(sessionPda);
      log("test submitted and locked", { silent: true });
      // The locked flag drives the whole end-of-exam UI, so read it back
      // straight away instead of leaving the screen stale for up to 30s.
      refresh();
      // Nothing left for this keypair to ever sign again -- return whatever
      // funding headroom wasn't spent instead of leaving it stranded, back
      // to the session's own authority -- the creator who actually funded
      // it at registration time (see RegisterStudents.tsx), not a shared
      // treasury. Best-effort: never throws, so it can't turn a successful
      // submission into a reported failure.
      //
      // Sweeps to `rentPayer`, not `authority`. They are the same wallet
      // on an unsponsored test, but on a sponsored one the payer is a
      // relayer and it is the relayer's money that funded this wallet --
      // sweeping to the creator would quietly hand it the sponsor's float.
      if (session) sweepUnusedFunds(studentKeypair, session.rentPayer);
    } catch (err) {
      const code = anchorErrorCode(err);
      if (code === "AlreadyLocked") {
        clearPending();
        clearExamAnswers(sessionPda);
        log("test submitted and locked", { silent: true });
        refresh();
        return;
      }
      if (code) {
        clearPending();
        log(`error: ${describeError(err)} -- this submission could not be completed`);
        return;
      }
      markPending();
      log(`error: ${describeError(err)}`);
    }
  };

  const handleSubmitTest = () => runExclusive(() => attemptSubmit("manual"));

  // Kept fresh every render so the event listeners below (registered once
  // per examActive transition, not every render) always call the current
  // attemptSubmit -- which itself closes over the current program/
  // studentKeypair -- instead of a stale one from whenever the listener
  // was first attached. A separate ref from handleSubmitTest (the manual-
  // click path) since this one needs its own "integrity-violation" reason
  // recorded, not "manual", if the network isn't there to send it.
  const autoSubmitRef = useRef(() => runExclusive(() => attemptSubmit("integrity-violation")));
  autoSubmitRef.current = () => runExclusive(() => attemptSubmit("integrity-violation"));

  // Requirement: if the exam window ends while the student is offline,
  // finalize the locally-stored attempt automatically rather than
  // leaving it to the student to notice and click Submit -- fires once
  // (the ref guards against every subsequent render with examOver still
  // true re-triggering it) the moment the countdown reaches zero,
  // regardless of whether the network is there to send it right now:
  // attemptSubmit's own classification (above) is what decides whether
  // that's a "keep retrying" or "already handled" outcome.
  const deadlineSubmitTriggered = useRef(false);
  useEffect(() => {
    if (!examOver || locked || deadlineSubmitTriggered.current) return;
    deadlineSubmitTriggered.current = true;
    runExclusive(() => attemptSubmit("deadline-reached"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runExclusive/attemptSubmit close over
    // this render's program/studentKeypair/sessionPda, which is exactly what should fire here.
  }, [examOver, locked]);

  // The actual reconnection response: on every offline -> online
  // transition, flush anything answered-but-unsaved, then retry a
  // previously-queued submission if one exists. Guarded by the same
  // mutex as every other trigger (runExclusive), and re-checks
  // `loadPendingSubmission` fresh each time rather than closing over a
  // possibly-stale `pendingReason` -- this can fire from a cold mount
  // (a student reopening the browser already online after being offline
  // when they closed it) where React state hasn't had a chance to seed
  // yet, but the localStorage record has.
  const wasOffline = useRef(onlineStatus === "offline");
  useEffect(() => {
    const cameBackOnline = wasOffline.current && onlineStatus === "online";
    wasOffline.current = onlineStatus === "offline";
    if (!cameBackOnline || !sessionPda) return;
    runExclusive(async () => {
      const pending = loadPendingSubmission(sessionPda);
      if (pending) {
        await attemptSubmit(pending.reason);
      } else {
        const count = await flushUnsavedAnswers();
        if (count > 0) log(`synced ${count} answer${count === 1 ? "" : "s"}`, { silent: true });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- same reasoning as the effect above.
  }, [onlineStatus, sessionPda]);

  // Periodic autosave. Until a flush lands, an answer exists only in React
  // state and localStorage -- recoverable on a reload, lost with the
  // device. Before this, nothing sent answers on its own: a student who
  // never pressed Save and never went offline had their whole paper ride
  // on the single flush inside attemptSubmit.
  //
  // Held in a ref and reassigned every render for the same reason
  // autoSubmitRef is: the interval below is registered once, and a
  // captured closure would keep flushing a stale `answers`.
  //
  // Bails before taking the mutex rather than inside it, so a quiet tick
  // costs nothing and does not log "already syncing" at a student who is
  // simply mid-submit. A pending submission is left to the reconnect
  // effect above, which retries the whole submit rather than just the
  // answers.
  const autoFlushRef = useRef<() => void>(() => {});
  autoFlushRef.current = () => {
    if (locked || examOver || onlineStatus === "offline" || !sessionPda) return;
    if (!submissionLoaded) return;
    if (loadPendingSubmission(sessionPda)) return;
    if (collectUnsavedAnswers().length === 0) return;
    runExclusive(async () => {
      const count = await flushUnsavedAnswers();
      if (count > 0) refresh();
    }).catch(() => {
      // Deliberately silent. This fires unprompted, so a flapping
      // connection would otherwise paint the activity log with errors
      // during an exam. The per-question "unsaved changes" badge and the
      // connection-status header already say the same thing persistently,
      // and every later trigger -- the next tick, a reconnect, the flush
      // inside attemptSubmit -- retries the same answers.
    });
  };

  useEffect(() => {
    const id = setInterval(() => autoFlushRef.current(), AUTOSAVE_INTERVAL_MS);
    return () => clearInterval(id);
  }, []);

  // The threshold trigger, so a fast answerer doesn't wait out the timer
  // with a large unsaved window. Runs on every answer change; collect is a
  // array scan over at most MAX_QUESTIONS and sends nothing when clean.
  useEffect(() => {
    if (collectUnsavedAnswers().length >= AUTOSAVE_DIRTY_THRESHOLD) autoFlushRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- collectUnsavedAnswers closes over
    // `answers` and `submission`; `answers` is the trigger and re-running on `submission` would
    // fire this again on the refresh that the flush itself causes.
  }, [answers]);

  const enterFullscreen = async () => {
    try {
      await document.documentElement.requestFullscreen();
    } catch (err) {
      log(`error: could not enter fullscreen -- ${describeError(err)}`);
    }
  };

  const [fullscreenActive, setFullscreenActive] = useState(false);
  useEffect(() => {
    const onChange = () => setFullscreenActive(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Browsers only support requestFullscreen() on some platforms at all (not
  // iOS Safari, notably) -- forcing an impossible requirement would just
  // trap those students, so the gate below only ever applies where the API
  // actually exists.
  const fullscreenSupported = typeof document.documentElement.requestFullscreen === "function";

  // True exactly when the exam is open but the student hasn't entered
  // fullscreen yet -- gates both the blocking popup below and `canAnswer`,
  // so there's no way to answer or submit while it's showing.
  const mustEnterFullscreen = examActive && fullscreenSupported && !fullscreenActive;
  const canAnswer = examActive && !mustEnterFullscreen;

  const [violations, setViolations] = useState(0);
  useEffect(() => {
    // Deliberately keyed on `examActive`, not `canAnswer`: violation
    // detection (tab-switch, fullscreen-exit) must keep running even while
    // the student is stuck on the fullscreen gate above, or repeatedly
    // exiting fullscreen while ignoring the gate would go uncounted.
    if (!examActive) return;

    let count = 0;
    const registerViolation = (reason: string) => {
      count += 1;
      setViolations(count);
      if (count >= MAX_INTEGRITY_VIOLATIONS) {
        log(`error: ${reason} (${count}/${MAX_INTEGRITY_VIOLATIONS}) -- auto-submitting your test`);
        autoSubmitRef.current();
      } else {
        log(
          `warning: ${reason} (${count}/${MAX_INTEGRITY_VIOLATIONS}) -- ${MAX_INTEGRITY_VIOLATIONS - count} more will auto-submit your test`
        );
      }
    };

    const onVisibility = () => {
      if (document.hidden) registerViolation("left the test screen");
    };
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) registerViolation("exited fullscreen");
    };
    // Genuinely blocks the clipboard write (unlike the others below, which
    // can only detect, not prevent) -- there's nothing legitimate to copy
    // on this page (see .exam-no-select in App.css), so any attempt is
    // both stopped and counted.
    const onCopy = (e: ClipboardEvent) => {
      e.preventDefault();
      registerViolation("attempted to copy exam content");
    };
    // Right-click is blocked outright (no "Copy"/"Save as..."/"Inspect"
    // shortcut) but not counted on its own -- an accidental right-click
    // isn't evidence of anything, unlike the others here.
    const onContextMenu = (e: MouseEvent) => e.preventDefault();
    // `window.print()` itself can't be blocked from script in most
    // browsers, only detected after the fact -- `beforeprint` fires
    // reliably whether triggered by Ctrl+P or the browser's own menu,
    // unlike trying to catch specific key combinations (which vary by OS/
    // browser and are trivial to miss).
    const onBeforePrint = () => registerViolation("attempted to print the exam page");

    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("copy", onCopy);
    document.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("beforeprint", onBeforePrint);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("beforeprint", onBeforePrint);
    };
  }, [examActive, log]);

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Take test</h2>
        <p className="hint error">that's not a valid test pubkey</p>
      </section>
    );
  }

  if (activeRoll === null || !studentKeypair) {
    return (
      <section className="card">
        <h2>Take test</h2>
        <p className="hint">Enter your name and roll number to begin -- no wallet needed.</p>
        {/* sr-only labels for the same reason as TakerLogin's: the
            placeholders vanish on first keystroke and are not announced
            as the fields' names. */}
        <form onSubmit={handleStart} noValidate>
          <div className="row wrap">
            <label className="sr-only" htmlFor="take-name">
              Full name
            </label>
            <input
              id="take-name"
              autoComplete="name"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="full name"
            />
            <label className="sr-only" htmlFor="take-roll">
              Roll number
            </label>
            <input
              id="take-roll"
              value={rollInput}
              onChange={(e) => setRollInput(e.target.value)}
              placeholder="roll number (e.g. 12 or 9A-07)"
            />
            {session !== null && (
              <>
                <label className="sr-only" htmlFor="take-code">
                  Exam code
                </label>
                <input
                  id="take-code"
                  className="mono"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  placeholder="exam code (from your slip)"
                  autoComplete="off"
                  spellCheck={false}
                  // Not type="password": it is printed on a slip the
                  // student is holding, and masking it only makes a
                  // 16-character transcription harder to check.
                />
              </>
            )}
            <button type="submit" disabled={checking || scanningCode}>
              Start
            </button>
          </div>
        </form>
        {/* Arriving with `?roll=` used to start the exam outright. On a v2
            session it no longer can -- the roll number is public and was
            never a credential -- so the code is asked for here rather
            than sending the student back to the full login form. */}
        {needsExamCode && activeRoll !== null && (
          <div className="code-prompt">
            <p className="hint">
              Enter the exam code for roll number {activeRoll}, or scan the QR code on your slip.
            </p>
            <div className="row">
              <label className="sr-only" htmlFor="take-code-only">
                Exam code
              </label>
              <input
                id="take-code-only"
                className="mono"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                placeholder="exam code (from your slip)"
                autoComplete="off"
                spellCheck={false}
              />
              <button type="button" disabled={scanningCode} onClick={() => applyCode(codeInput.trim())}>
                Continue
              </button>
            </div>
          </div>
        )}
        {/* Scanning is the intended path: the code is 80 bits because it
            can be brute-forced offline, which makes it too long to type
            reliably. `capture` asks a phone for its camera directly. */}
        {needsExamCode && (
          <label className="hint scan-slip">
            <span>or scan your slip:</span>
            <input
              type="file"
              accept="image/*"
              capture="environment"
              disabled={scanningCode}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleScanCode(file);
                e.target.value = "";
              }}
            />
          </label>
        )}
        {codeRejected && (
          <p className="hint error">
            That exam code isn't the one for roll number {activeRoll}. Check you're reading your own slip --
            the code and the roll number have to match.
          </p>
        )}
        {scanningCode && <p className="hint">reading your slip...</p>}
        {checking && <p className="hint">checking your registration...</p>}
        {loginError && <p className="hint error">{loginError}</p>}
        {/* Distinct from the real "not registered" message below --
            registrationCheckFailed means the check itself couldn't run
            (almost always offline), not that it ran and found nothing.
            Retries automatically the moment onlineStatus flips back to
            "online" (see the mount effect above), so this is the only
            thing shown while that's pending -- never the false negative
            a genuinely offline student would otherwise see. */}
        {!checking && registrationCheckFailed && activeRoll !== null && (
          <p className="hint error">
            Couldn't check your registration -- you may be offline. This will retry automatically once your
            connection is back.
          </p>
        )}
        {!checking && !registrationCheckFailed && !loginError && activeRoll !== null && !registration && (
          <p className="hint error">
            Roll number {activeRoll} isn't registered for this test. Ask your teacher to register you, then try
            again.
          </p>
        )}
      </section>
    );
  }

  return (
    <>
      {mustEnterFullscreen && (
        <div className="fullscreen-gate" role="dialog" aria-modal="true" aria-labelledby="fullscreen-gate-title">
          <div className="fullscreen-gate-card">
            <h2 id="fullscreen-gate-title">Fullscreen required</h2>
            <p>
              This exam must be taken in fullscreen. Leaving it, switching tabs/apps, copying content, or printing
              the page during the test is logged and auto-submits your test after {MAX_INTEGRITY_VIOLATIONS} times.
            </p>
            <button onClick={enterFullscreen}>Enter fullscreen and continue</button>
          </div>
        </div>
      )}

      <section className="card">
        {/* The test's own name, once loaded -- "Take test" is what the
            sidebar link already says, so repeating it here told a student
            nothing about which exam they were looking at. Falls back while
            the session is still loading. */}
        <div className="row wrap" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
          <h2 style={{ margin: 0 }}>{session?.name || "Take test"}</h2>
          {/* Persistent but unobtrusive -- a badge in the header, not a
              banner or a toast (log.tsx's toasts auto-dismiss after
              4.5s, which is wrong for something that needs to stay
              visible for as long as the underlying state does). */}
          <Badge tone={connectionStatus.tone}>
            {connectionStatus.icon} {connectionStatus.label}
          </Badge>
        </div>
        <p className="mono">{sessionPda.toBase58()}</p>
        <p className="hint">
          {registration?.name} (Roll No. {activeRoll}) -- {funded ? "ready" : "setting up..."}, no wallet needed.
        </p>
        {!session && legacy && <p className="error">{LEGACY_SESSION_MESSAGE}</p>}
        {!session && !legacy && <p>loading test...</p>}
        {session && !session.isUnlocked && (
          <p>
            This exam hasn't started yet.{" "}
            {secondsUntilStart !== null && secondsUntilStart > 0 && `Starts in ${formatClock(secondsUntilStart, true)}.`}
          </p>
        )}
        {session?.isUnlocked && !session.contentKeyRevealed && (
          <p className="hint">Waiting for the question-paper key to be revealed by the test creator...</p>
        )}
        {session?.contentKeyRevealed && !questions && !paperHashMismatch && <p>loading questions...</p>}
        {paperHashMismatch && (
          <p className="hint error">
            The question paper failed integrity verification -- it does not match the hash committed at test
            creation. Do not proceed; contact the test creator.
          </p>
        )}
        {session?.isUnlocked && (locked || examOver) && (
          <p>{locked ? "Your test is locked and final." : "Time's up -- no more changes accepted."}</p>
        )}
        {(locked || examOver) && (
          <p>
            <Link to={`/session/${sessionPda.toBase58()}/results?roll=${activeRoll}`}>View results</Link>
          </p>
        )}
        {examActive && violations > 0 && (
          <p className="hint error" style={{ marginTop: 10 }}>
            {violations}/{MAX_INTEGRITY_VIOLATIONS} integrity warnings -- {MAX_INTEGRITY_VIOLATIONS - violations} more
            will auto-submit your test.
          </p>
        )}
      </section>

      {/* Outside the header card on purpose. `position: sticky` only sticks
          within its own parent's box, and that card ends a few pixels
          below the timer -- so while the CSS said "sticky", the timer
          scrolled off the top of a phone screen along with the card and
          was gone for the rest of the paper. As a sibling of the sections
          its containing block is the page column, which spans the whole
          scroll. */}
      {session?.isUnlocked && !locked && !examOver && secondsLeft !== null && (
        <div
          className={
            "exam-timer" +
            (secondsLeft <= 60 ? " exam-timer-danger" : secondsLeft <= 300 ? " exam-timer-warning" : "")
          }
        >
          <span className="exam-timer-label">Time left</span>
          <span className="exam-timer-clock mono">{formatClock(secondsLeft)}</span>
        </div>
      )}

      {questions && answers && (
        <>
          <section className="card exam-no-select">
            <div className="question-nav-legend">
              <span><span className="question-nav-dot answered" /> Answered</span>
              <span><span className="question-nav-dot marked" /> Marked for review</span>
              <span><span className="question-nav-dot" /> Not visited</span>
            </div>
            <div className="question-nav" ref={questionNavRef}>
              {questions.map((_, i) => {
                const classes = [
                  i === currentIndex ? "current" : "",
                  submission && submittedAnswerFor(submission, i) ? "answered" : "",
                  marked.has(i) ? "marked" : "",
                ]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <button key={i} type="button" disabled={busy} onClick={() => setCurrentIndex(i)} className={classes}>
                    {i + 1}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="card exam-no-select">
            <h2>
              Question {currentIndex + 1} of {questions.length}
            </h2>
            {questions[currentIndex].imageDataUri && (
              <img
                src={questions[currentIndex].imageDataUri}
                alt=""
                style={{ maxWidth: "100%", maxHeight: 360, borderRadius: 8, display: "block", marginBottom: 12 }}
              />
            )}
            <p>{questions[currentIndex].prompt}</p>
            <AnswerInput
              question={questions[currentIndex]}
              answer={answers[currentIndex]}
              disabled={!canAnswer || busy}
              onChange={(a) => {
                setAnswers((prev) => prev && prev.map((old, i) => (i === currentIndex ? a : old)));
                // Persisted on every change, not only on save -- this is
                // what survives a reload/outage before "Save answer" or
                // "Save all" ever reaches the chain. Never depends on
                // that network call succeeding first, per this feature's
                // own requirement.
                if (sessionPda && activeRoll !== null && questions) {
                  saveExamAnswer(sessionPda, activeRoll, currentIndex, a, questions.length);
                }
              }}
            />
            <div className="row wrap exam-actions" style={{ marginTop: 12 }}>
              <button disabled={!canAnswer || busy} onClick={() => handleSave(currentIndex)}>
                Save answer
              </button>
              {currentIndex < questions.length - 1 && (
                <button type="button" disabled={busy} onClick={handleSkip}>
                  Skip for now
                </button>
              )}
              <button type="button" disabled={!canAnswer || busy} onClick={handleSaveAll}>
                Save all
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  setMarked((prev) => {
                    const next = new Set(prev);
                    if (next.has(currentIndex)) next.delete(currentIndex);
                    else next.add(currentIndex);
                    return next;
                  })
                }
              >
                {marked.has(currentIndex) ? "Unmark" : "Mark for review"}
              </button>
              {(() => {
                const saved = submission ? submittedAnswerFor(submission, currentIndex) : null;
                const dirty = !saved || !bytesEqual(saved, canonicalizeAnswerSafe(answers[currentIndex]));
                return <Badge tone={dirty ? "warning" : "success"}>{dirty ? "unsaved changes" : "saved"}</Badge>;
              })()}
            </div>
          </section>

          <section className="card">
            <button disabled={!canAnswer || busy} onClick={() => setShowReviewModal(true)}>
              Submit test
            </button>
            <p className="hint">Locks your answers immediately -- you can't change anything after this.</p>
          </section>

          <Modal open={showReviewModal} onClose={() => setShowReviewModal(false)} title="Review before you submit">
            {(() => {
              const answeredCount = questions.filter(
                (_, i) => submission && submittedAnswerFor(submission, i)
              ).length;
              const unansweredCount = questions.length - answeredCount;
              return (
                <>
                  <KeyValueList>
                    <KeyValueRow label="Answered">{answeredCount}</KeyValueRow>
                    <KeyValueRow label="Unanswered">{unansweredCount}</KeyValueRow>
                    <KeyValueRow label="Marked for review">{marked.size}</KeyValueRow>
                  </KeyValueList>
                  {unansweredCount > 0 && (
                    <p className="hint error" style={{ marginTop: 10 }}>
                      {unansweredCount} question{unansweredCount === 1 ? "" : "s"} still unanswered.
                    </p>
                  )}
                  <p className="hint" style={{ marginTop: 10 }}>
                    Submitting locks your answers immediately -- you can't change anything after this.
                  </p>
                  <div className="row wrap" style={{ marginTop: 14 }}>
                    <button
                      disabled={busy}
                      onClick={() => {
                        setShowReviewModal(false);
                        handleSubmitTest();
                      }}
                    >
                      {busy ? "Submitting..." : "Confirm submit"}
                    </button>
                    <button type="button" onClick={() => setShowReviewModal(false)}>
                      Keep reviewing
                    </button>
                  </div>
                </>
              );
            })()}
          </Modal>
        </>
      )}
    </>
  );
}

function canonicalizeAnswerSafe(a: RawAnswer): Uint8Array {
  try {
    return canonicalizeAnswer(a);
  } catch {
    return new Uint8Array();
  }
}
