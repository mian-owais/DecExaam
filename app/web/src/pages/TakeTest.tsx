import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Keypair, PublicKey } from "@solana/web3.js";
import AnswerInput from "../components/AnswerInput";
import Badge from "../components/Badge";
import Modal from "../components/Modal";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { useLocalClock, useTestSessionState } from "../hooks";
import { useLog } from "../log";
import { bytesEqual, canonicalizeAnswer, decodeAnswer } from "../answerKey";
import { decryptPaper } from "../paperCrypto";
import { describeError, sendInBatches, sha256, statusLabel } from "../solana";
import { storage } from "../storage";
import { ensureStudentFunded, programForStudent, sweepUnusedFunds, walletForStudent } from "../studentIdentity";
import {
  deriveStudentKeypair,
  fetchRegistration,
  resolveStudentLogin,
  type StudentRegistrationAccount,
} from "../rollNumber";
import { emptyRawAnswer, Question, RawAnswer } from "../questionTypes";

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
  // skips the name/CNIC login below entirely, going straight to that roll
  // number's exam. A student arriving with no query param starts at
  // `activeRoll === null` and has to log in below instead.
  const [activeRoll, setActiveRoll] = useState<number | null>(() => parseRoll(searchParams.get("roll") ?? ""));
  const [nameInput, setNameInput] = useState("");
  const [cnicInput, setCnicInput] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [registration, setRegistration] = useState<StudentRegistrationAccount | null>(null);
  const [studentKeypair, setStudentKeypair] = useState<Keypair | null>(null);

  /**
   * A student never learns their own roll number -- only their name and
   * CNIC, same as what the teacher registered them with. `resolveStudentLogin`
   * does the reverse lookup (CNIC -> roll number via `CnicMarker`) and the
   * case-insensitive name check as a second factor.
   */
  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionPda) return;
    const name = nameInput.trim();
    const cnic = cnicInput.trim();
    if (!name || !cnic) {
      log("error: enter your name and CNIC");
      return;
    }
    setChecking(true);
    setLoginError(null);
    try {
      const rollNumber = await resolveStudentLogin(sessionPda, name, cnic);
      if (rollNumber === null) {
        setLoginError(
          "Name and CNIC don't match our records for this test. Check both and try again, or ask your teacher to register you."
        );
        return;
      }
      setActiveRoll(rollNumber);
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (!sessionPda || activeRoll === null) {
      setRegistration(null);
      setStudentKeypair(null);
      return;
    }
    setChecking(true);
    Promise.all([fetchRegistration(sessionPda, activeRoll), deriveStudentKeypair(sessionPda, activeRoll)])
      .then(([reg, kp]) => {
        setRegistration(reg);
        setStudentKeypair(reg ? kp : null);
      })
      .catch((err) => log(`error: ${describeError(err)}`))
      .finally(() => setChecking(false));
  }, [sessionPda, activeRoll, log]);

  const program = useMemo(() => (studentKeypair ? programForStudent(studentKeypair) : null), [studentKeypair]);
  const { session, submission, now } = useTestSessionState(sessionPda, studentKeypair?.publicKey ?? null);

  // Smooth 1s countdown between the (once-a-minute) chain-clock syncs --
  // see useLocalClock.
  const localNow = useLocalClock(now);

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

  useEffect(() => {
    if (!questions || initialized.current) return;
    initialized.current = true;
    setAnswers(
      questions.map((q, i) => {
        const saved = submission?.answers[i];
        return saved && saved.length > 0 ? decodeAnswer(q, new Uint8Array(saved)) : emptyRawAnswer(q);
      })
    );
  }, [questions, submission]);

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

  // Below reference sessionPda/studentKeypair before the component's own
  // "invalid session"/"no roll entered yet" early returns (further down)
  // would otherwise narrow them to non-null -- every hook in this
  // component must run unconditionally on every render (React's Rules of
  // Hooks), so hooks can't be declared after an early return. Each guard
  // clause re-establishes the same non-null narrowing locally instead.
  const handleSave = async (index: number) => {
    if (!answers || !program || !studentKeypair || !sessionPda) return;
    setBusy(true);
    try {
      const bytes = canonicalizeAnswer(answers[index]);
      await program.methods
        .submitAnswer(index, Buffer.from(bytes))
        .accounts({ candidate: studentKeypair.publicKey, testSession: sessionPda })
        .rpc();
      // Silent: this fires once per saved answer, up to once per question --
      // routine confirmation, not something worth interrupting the screen
      // for. The "saved"/"unsaved changes" badge next to the button already
      // gives persistent (non-disappearing) feedback either way.
      log(`saved answer for question ${index + 1}`, { silent: true });
      if (questions && index < questions.length - 1) {
        setCurrentIndex(index + 1);
      }
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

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
      const saved = submission?.answers[i];
      if (saved && bytesEqual(new Uint8Array(saved), bytes)) return;
      dirty.push({ index: i, bytes });
    });
    return dirty;
  };

  // Batches every unsaved answer into as few transactions as possible (via
  // sendInBatches, the same helper RegisterStudents.tsx uses) instead of
  // one submitAnswer per question -- a 120-question exam answered end-to-
  // end and saved once collapses from 120 signatures to ~12.
  const flushUnsavedAnswers = async (): Promise<number> => {
    if (!program || !studentKeypair || !sessionPda) return 0;
    const dirty = collectUnsavedAnswers();
    if (dirty.length === 0) return 0;
    const wallet = walletForStudent(studentKeypair);
    const instructions = await Promise.all(
      dirty.map(({ index, bytes }) =>
        program.methods
          .submitAnswer(index, Buffer.from(bytes))
          .accounts({ candidate: studentKeypair.publicKey, testSession: sessionPda })
          .instruction()
      )
    );
    await sendInBatches(wallet, instructions);
    return dirty.length;
  };

  const handleSaveAll = async () => {
    setBusy(true);
    try {
      const count = await flushUnsavedAnswers();
      log(
        count > 0
          ? `saved ${count} answer${count === 1 ? "" : "s"}`
          : "info: nothing to save -- every answered question is already saved",
        { silent: true }
      );
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  // Pure local navigation -- no save, no on-chain write. Nothing typed but
  // unsaved is lost (it stays in `answers` state, same as clicking a number
  // in the question-nav grid does), so a student can leave a question
  // blank for now and come back to it later via either this or that grid.
  const handleSkip = () => {
    if (!questions) return;
    setCurrentIndex((i) => Math.min(i + 1, questions.length - 1));
  };

  const handleSubmitTest = async () => {
    if (!program || !studentKeypair || !sessionPda) return;
    setBusy(true);
    try {
      // Flush anything answered-but-unsaved first -- otherwise submitting
      // straight away silently locks in only whatever was individually
      // saved already, discarding any in-progress edits on the current
      // question or answers a "save at the end" student never clicked
      // "Save answer" for one at a time.
      await flushUnsavedAnswers();
      await program.methods
        .submitTest()
        .accounts({ candidate: studentKeypair.publicKey, testSession: sessionPda })
        .rpc();
      log("test submitted and locked", { silent: true });
      // Nothing left for this keypair to ever sign again -- return whatever
      // funding headroom wasn't spent instead of leaving it stranded, back
      // to the session's own authority -- the creator who actually funded
      // it at registration time (see RegisterStudents.tsx), not a shared
      // treasury. Best-effort: never throws, so it can't turn a successful
      // submission into a reported failure.
      if (session) sweepUnusedFunds(studentKeypair, session.authority);
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  // Kept fresh every render so the event listeners below (registered once
  // per examActive transition, not every render) always call the current
  // handleSubmitTest -- which itself closes over the current program/
  // studentKeypair -- instead of a stale one from whenever the listener
  // was first attached.
  const handleSubmitTestRef = useRef(handleSubmitTest);
  handleSubmitTestRef.current = handleSubmitTest;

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
        handleSubmitTestRef.current();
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
        <p className="hint">Enter your name and CNIC to begin -- no wallet needed.</p>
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
            <label className="sr-only" htmlFor="take-cnic">
              CNIC
            </label>
            <input
              id="take-cnic"
              value={cnicInput}
              onChange={(e) => setCnicInput(e.target.value)}
              placeholder="CNIC (e.g. 42101-1234567-1)"
            />
            <button type="submit" disabled={checking}>
              Start
            </button>
          </div>
        </form>
        {checking && <p className="hint">checking your registration...</p>}
        {loginError && <p className="hint error">{loginError}</p>}
        {!checking && !loginError && activeRoll !== null && !registration && (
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
        <h2>{session?.name || "Take test"}</h2>
        <p className="mono">{sessionPda.toBase58()}</p>
        <p className="hint">
          {registration?.name} (Roll No. {activeRoll}) -- {funded ? "ready" : "setting up..."}, no wallet needed.
        </p>
        {!session && <p>loading test...</p>}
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
                  submission?.answers[i]?.length ? "answered" : "",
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
            <p>{questions[currentIndex].prompt}</p>
            <AnswerInput
              question={questions[currentIndex]}
              answer={answers[currentIndex]}
              disabled={!canAnswer || busy}
              onChange={(a) => setAnswers((prev) => prev && prev.map((old, i) => (i === currentIndex ? a : old)))}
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
                const saved = submission?.answers[currentIndex];
                const dirty =
                  !saved || !bytesEqual(new Uint8Array(saved), canonicalizeAnswerSafe(answers[currentIndex]));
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
              const answeredCount = questions.filter((_, i) => submission?.answers[i]?.length).length;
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
