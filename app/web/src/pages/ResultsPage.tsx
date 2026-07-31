import { useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { useTestSessionState } from "../hooks";
import Badge from "../components/Badge";
import { useLog } from "../log";
import { decodeAnswer } from "../answerKey";
import { describeError, statusLabel } from "../solana";
import { storage } from "../storage";
import { deriveStudentKeypair, fetchRegistration, type StudentRegistrationAccount } from "../rollNumber";
import type { Question, RawAnswer } from "../questionTypes";

function describeRawAnswer(question: Question, answer: RawAnswer): string {
  if (answer.type === "mcq" && question.type === "mcq") {
    return answer.selectedOptionIndex >= 0
      ? question.options[answer.selectedOptionIndex] ?? `option ${answer.selectedOptionIndex}`
      : "(unanswered)";
  }
  if (answer.type === "trueFalse") return answer.value ? "True" : "False";
  if (answer.type === "blank") return answer.text || "(unanswered)";
  if (answer.type === "matching" && question.type === "matching") {
    if (answer.rightIndices.every((i) => i < 0)) return "(unanswered)";
    return answer.rightIndices.map((ri, li) => `${question.left[li]} -> ${question.right[ri] ?? "?"}`).join(", ");
  }
  return "";
}

function parseRoll(value: string): number | null {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export default function ResultsPage() {
  const { pda } = useParams<{ pda: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { log } = useLog();

  const sessionPda = useMemo(() => {
    try {
      return pda ? new PublicKey(pda) : null;
    } catch {
      return null;
    }
  }, [pda]);

  const rollInput = searchParams.get("roll") ?? "";
  const candidateInput = searchParams.get("candidate") ?? "";
  const [resolving, setResolving] = useState(false);
  const [registration, setRegistration] = useState<StudentRegistrationAccount | null>(null);
  const [derivedPubkey, setDerivedPubkey] = useState<PublicKey | null>(null);

  useEffect(() => {
    setRegistration(null);
    setDerivedPubkey(null);
    const roll = parseRoll(rollInput);
    if (!sessionPda || roll === null) return;
    setResolving(true);
    Promise.all([deriveStudentKeypair(sessionPda, roll), fetchRegistration(sessionPda, roll)])
      .then(([kp, reg]) => {
        setDerivedPubkey(kp.publicKey);
        setRegistration(reg);
      })
      .catch((err) => log(`error: ${describeError(err)}`))
      .finally(() => setResolving(false));
  }, [sessionPda, rollInput, log]);

  const candidatePda = useMemo(() => {
    if (derivedPubkey) return derivedPubkey;
    try {
      return candidateInput ? new PublicKey(candidateInput) : null;
    } catch {
      return null;
    }
  }, [derivedPubkey, candidateInput]);

  const { session, submission } = useTestSessionState(sessionPda, candidatePda);
  const [questions, setQuestions] = useState<Question[] | null>(null);

  useEffect(() => {
    setQuestions(null);
    if (!session?.isUnlocked) return;
    storage
      .get(session.questionsUri)
      .then((bytes) => setQuestions(JSON.parse(new TextDecoder().decode(bytes)) as Question[]))
      .catch((err) => log(`failed to load question paper: ${describeError(err)}`));
  }, [session, log]);

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Results</h2>
        <p className="hint error">that's not a valid session pubkey</p>
      </section>
    );
  }

  const status = session ? statusLabel(session.status) : null;
  const rollNumber = parseRoll(rollInput);

  return (
    <>
      <section className="card">
        <h2>Results</h2>
        <p className="mono">{sessionPda.toBase58()}</p>
        <label>
          Roll number
          <input
            value={rollInput}
            onChange={(e) => setSearchParams(e.target.value ? { roll: e.target.value } : {})}
            placeholder="roll number"
            type="number"
            min={1}
          />
        </label>
        {resolving && <p className="hint">looking up...</p>}
        {!resolving && rollNumber !== null && !registration && (
          <p className="hint error">Roll number {rollNumber} isn't registered for this test.</p>
        )}
        {registration && (
          <p className="hint">
            {registration.name} (Roll No. {registration.rollNumber})
          </p>
        )}
        <details style={{ marginTop: 8 }}>
          <summary className="hint">Or look up by raw candidate pubkey</summary>
          <input
            value={candidateInput}
            onChange={(e) => setSearchParams(e.target.value ? { candidate: e.target.value } : {})}
            placeholder="candidate pubkey"
            style={{ marginTop: 6 }}
          />
        </details>
      </section>

      {status !== "completed" && (
        <section className="card">
          <p>Results aren't available yet -- waiting for the answer key to be revealed (status: {status ?? "..."}).</p>
        </section>
      )}

      {status === "completed" && candidatePda && (
        <section className="card">
          {!submission ? (
            <p>no submission found for this candidate</p>
          ) : !submission.scored ? (
            <p>submission exists but hasn't been scored yet -- ask the authority to score it from the dashboard.</p>
          ) : !questions ? (
            <p>loading question paper...</p>
          ) : (
            <>
              <div className="score-hero">
                <span className="score-hero-value">
                  {submission.score}
                  <span className="score-hero-total">/{questions.length}</span>
                </span>
                <Badge tone={submission.score === questions.length ? "success" : "accent"}>
                  {Math.round((submission.score / questions.length) * 100)}%
                </Badge>
              </div>
              {rollNumber !== null && (
                <p>
                  <Link to={`/session/${sessionPda.toBase58()}/certificate?roll=${rollNumber}`}>
                    View certificate
                  </Link>
                </p>
              )}
              <div className="table-scroll">
                <table>
                  <tbody>
                    {questions.map((q, i) => {
                      const answerBytes = new Uint8Array(submission.answers[i] ?? []);
                      const raw = decodeAnswer(q, answerBytes);
                      const accepted = session?.revealedAnswerKey[i]?.accepted ?? [];
                      const correct = accepted.some(
                        (a) => a.length === answerBytes.length && a.every((b, bi) => b === answerBytes[bi])
                      );
                      return (
                        <tr key={i}>
                          <td>Q{i + 1}</td>
                          <td>{q.prompt}</td>
                          <td>{describeRawAnswer(q, raw)}</td>
                          <td>
                            <Badge tone={correct ? "success" : "danger"}>{correct ? "correct" : "incorrect"}</Badge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
