import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Keypair, PublicKey } from "@solana/web3.js";
import AnswerInput from "../components/AnswerInput";
import Badge from "../components/Badge";
import { useTestSessionState } from "../hooks";
import { useLog } from "../log";
import { bytesEqual, canonicalizeAnswer, decodeAnswer } from "../answerKey";
import { decryptPaper } from "../paperCrypto";
import { describeError, sha256, statusLabel } from "../solana";
import { storage } from "../storage";
import { ensureStudentFunded, programForStudent } from "../studentIdentity";
import { deriveStudentKeypair, fetchRegistration, type StudentRegistrationAccount } from "../rollNumber";
import { emptyRawAnswer, Question, RawAnswer } from "../questionTypes";

function parseRoll(value: string): number | null {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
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
  const [rollInput, setRollInput] = useState(searchParams.get("roll") ?? "");
  const [activeRoll, setActiveRoll] = useState<number | null>(() => parseRoll(searchParams.get("roll") ?? ""));
  const [checking, setChecking] = useState(false);
  const [registration, setRegistration] = useState<StudentRegistrationAccount | null>(null);
  const [studentKeypair, setStudentKeypair] = useState<Keypair | null>(null);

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

  // `now` only refreshes every 2s (one chain-clock poll per tick of
  // useTestSessionState), which reads as a choppy, delayed countdown. This
  // ticks a local clock every second in between, re-synced to the polled
  // chain time whenever a fresh one lands, so the timer moves smoothly but
  // never drifts far from the source of truth the program actually gates on.
  const [localNow, setLocalNow] = useState<number | null>(null);
  useEffect(() => {
    if (now === null) return;
    setLocalNow(now);
    const interval = setInterval(() => setLocalNow((n) => (n === null ? null : n + 1)), 1000);
    return () => clearInterval(interval);
  }, [now]);

  const [funded, setFunded] = useState(false);
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [paperHashMismatch, setPaperHashMismatch] = useState(false);
  const [answers, setAnswers] = useState<RawAnswer[] | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const initialized = useRef(false);

  useEffect(() => {
    if (!studentKeypair) return;
    setFunded(false);
    ensureStudentFunded(studentKeypair)
      .then(() => setFunded(true))
      .catch((err) => log(`airdrop failed: ${describeError(err)}`));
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
      .catch((err) => log(`failed to load question paper: ${describeError(err)}`));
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
  const canAnswer = !!session?.isUnlocked && !locked && !examOver;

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
      log(`saved answer for question ${index + 1}`);
      if (questions && index < questions.length - 1) {
        setCurrentIndex(index + 1);
      }
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitTest = async () => {
    if (!program || !studentKeypair || !sessionPda) return;
    setBusy(true);
    try {
      await program.methods
        .submitTest()
        .accounts({ candidate: studentKeypair.publicKey, testSession: sessionPda })
        .rpc();
      log("test submitted and locked");
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  // Kept fresh every render so the event listeners below (registered once
  // per canAnswer transition, not every render) always call the current
  // handleSubmitTest -- which itself closes over the current program/
  // studentKeypair -- instead of a stale one from whenever the listener
  // was first attached.
  const handleSubmitTestRef = useRef(handleSubmitTest);
  handleSubmitTestRef.current = handleSubmitTest;

  const enterFullscreen = async () => {
    try {
      await document.documentElement.requestFullscreen();
    } catch (err) {
      log(`error: could not enter fullscreen: ${describeError(err)}`);
    }
  };

  const [fullscreenActive, setFullscreenActive] = useState(false);
  useEffect(() => {
    const onChange = () => setFullscreenActive(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const [violations, setViolations] = useState(0);
  useEffect(() => {
    if (!canAnswer) return;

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

    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, [canAnswer, log]);

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Take test</h2>
        <p className="hint error">that's not a valid session pubkey</p>
      </section>
    );
  }

  if (activeRoll === null || !studentKeypair) {
    return (
      <section className="card">
        <h2>Take test</h2>
        <p className="hint">Enter your roll number to begin -- no wallet needed.</p>
        <div className="row">
          <input
            value={rollInput}
            onChange={(e) => setRollInput(e.target.value)}
            placeholder="roll number"
            type="number"
            min={1}
          />
          <button
            disabled={checking}
            onClick={() => {
              const n = parseRoll(rollInput);
              if (n === null) {
                log("error: enter a valid roll number");
                return;
              }
              setActiveRoll(n);
            }}
          >
            Start
          </button>
        </div>
        {checking && <p className="hint">checking roll number...</p>}
        {!checking && activeRoll !== null && !registration && (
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
      <section className="card">
        <h2>Take test</h2>
        <p className="mono">{sessionPda.toBase58()}</p>
        <p className="hint">
          {registration?.name} (Roll No. {activeRoll}) -- {funded ? "ready" : "setting up..."}, no wallet needed.
        </p>
        {!session && <p>loading session...</p>}
        {session && !session.isUnlocked && (
          <p>
            This exam hasn't started yet.{" "}
            {secondsUntilStart !== null && secondsUntilStart > 0 && `Starts in ${secondsUntilStart}s.`}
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
        {session?.isUnlocked && (locked || examOver) && (
          <p>{locked ? "Your test is locked and final." : "Time's up -- no more changes accepted."}</p>
        )}
        {(locked || examOver) && (
          <p>
            <Link to={`/session/${sessionPda.toBase58()}/results?roll=${activeRoll}`}>View results</Link>
          </p>
        )}
        {canAnswer && !fullscreenActive && typeof document.documentElement.requestFullscreen === "function" && (
          <div className="row wrap" style={{ marginTop: 10 }}>
            <button type="button" onClick={enterFullscreen}>
              Enter fullscreen
            </button>
            <p className="hint" style={{ margin: 0 }}>
              Recommended to reduce distractions -- leaving it (or switching tabs/apps) is logged and auto-submits
              your test after {MAX_INTEGRITY_VIOLATIONS} times.
            </p>
          </div>
        )}
        {canAnswer && violations > 0 && (
          <p className="hint error" style={{ marginTop: 10 }}>
            {violations}/{MAX_INTEGRITY_VIOLATIONS} integrity warnings -- {MAX_INTEGRITY_VIOLATIONS - violations} more
            will auto-submit your test.
          </p>
        )}
      </section>

      {questions && answers && (
        <>
          <section className="card">
            <div className="question-nav">
              {questions.map((_, i) => (
                <button
                  key={i}
                  type="button"
                  disabled={busy}
                  onClick={() => setCurrentIndex(i)}
                  className={i === currentIndex ? "current" : submission?.answers[i]?.length ? "answered" : ""}
                >
                  {i + 1}
                </button>
              ))}
            </div>
          </section>

          <section className="card">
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
            <div className="row" style={{ marginTop: 12 }}>
              <button disabled={!canAnswer || busy} onClick={() => handleSave(currentIndex)}>
                Save answer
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
            <button disabled={!canAnswer || busy} onClick={handleSubmitTest}>
              Submit test
            </button>
            <p className="hint">Locks your answers immediately -- you can't change anything after this.</p>
          </section>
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
