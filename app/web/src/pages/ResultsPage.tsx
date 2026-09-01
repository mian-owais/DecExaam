import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { useAnchorWallet, useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useTestSessionState } from "../hooks";
import Badge from "../components/Badge";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import CopyableMono from "../components/CopyableMono";
import Icon from "../components/Icon";
import Tabs from "../components/Tabs";
import Skeleton from "../components/Skeleton";
import EmptyState from "../components/EmptyState";
import { useLog } from "../log";
import { answerKeyCommitment, bytesEqual, decodeAnswer } from "../answerKey";
import { decryptPaper } from "../paperCrypto";
import { describeError, programFor, readOnlyProgram, sha256, statusLabel, submissionPda } from "../solana";
import { storage } from "../storage";
import { downloadBlob } from "../certificateImage";
import {
  cnicMarkerPda,
  deriveStudentKeypair,
  fetchRegistration,
  listRegistrations,
  rosterPda,
  type StudentRegistrationAccount,
} from "../rollNumber";
import { reclaimNoShowFunds } from "../studentIdentity";
import { buildCsv } from "../csv";
import type { Question, RawAnswer } from "../questionTypes";

type ClassResultRow = {
  rollNumber: number;
  name: string;
  cnicHash: number[];
  score: number | null;
  questionCount: number;
  scored: boolean;
  /**
   * A submission account exists at all, distinct from `scored`. Once a
   * session reaches "completed", every EXISTING submission has already
   * been scored (`endTest` blocks any new `submit_answer` before finalize
   * ever runs -- see the on-chain state machine in state.rs), so
   * `!scored` at that point should already imply "never submitted." This
   * field checks that directly rather than assuming it, since the
   * distinction matters: reclaiming a no-show's funds is safe, but doing
   * that to a real (if unscored, e.g. a partially-completed finalize)
   * attempt would destroy it.
   */
  hasSubmission: boolean;
};

function toCsv(rows: ClassResultRow[]): string {
  const header = ["Roll Number", "Name", "Score", "Total", "Percentage", "Status"];
  const body = rows.map((r) => {
    const pct = r.scored && r.questionCount > 0 ? `${Math.round(((r.score ?? 0) / r.questionCount) * 100)}%` : "";
    return [
      String(r.rollNumber),
      r.name,
      r.scored ? String(r.score) : "",
      String(r.questionCount),
      pct,
      r.scored ? "scored" : r.hasSubmission ? "not scored yet" : "no submission",
    ];
  });
  return buildCsv([header, ...body]);
}

function toHex(bytes: number[] | Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

type Provenance = { signature: string; blockTime: number | null } | null;

function describeRawAnswer(question: Question, answer: RawAnswer): string {
  if (answer.type === "mcq" && question.type === "mcq") {
    return answer.selectedOptionIndex >= 0
      ? question.options[answer.selectedOptionIndex] ?? `option ${answer.selectedOptionIndex}`
      : "(unanswered)";
  }
  if (answer.type === "trueFalse") return answer.value ? "True" : "False";
  return "";
}

/**
 * The answer(s) that would have been marked correct, as readable text.
 *
 * `accepted` is the canonical byte form revealed on-chain, the same encoding
 * a student's own answer is stored in -- so it decodes back through exactly
 * the same path their answer does. A question can accept more than one
 * variant (MAX_ACCEPTED_PER_QUESTION in state.rs), hence the join.
 */
function describeAcceptedAnswers(question: Question, accepted: Uint8Array[]): string {
  const texts = accepted
    .map((bytes) => describeRawAnswer(question, decodeAnswer(question, new Uint8Array(bytes))))
    .filter((text) => text.length > 0);
  return texts.length > 0 ? texts.join(" or ") : "--";
}

function parseRoll(value: string): number | null {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Green for a strong score, amber for a middling one, red for a weak one -- same three-tier read as the Badge tones already used elsewhere for pass/fail-shaped data. */
function scoreTone(pct: number): "success" | "warning" | "danger" {
  if (pct >= 0.8) return "success";
  if (pct >= 0.5) return "warning";
  return "danger";
}

export default function ResultsPage() {
  const { pda } = useParams<{ pda: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { log } = useLog();
  const { publicKey } = useWallet();
  const anchorWallet = useAnchorWallet();

  const sessionPda = useMemo(() => {
    try {
      return pda ? new PublicKey(pda) : null;
    } catch {
      return null;
    }
  }, [pda]);

  const rollInput = searchParams.get("roll") ?? "";
  const candidateInput = searchParams.get("candidate") ?? "";
  const [searchMode, setSearchMode] = useState<"roll" | "pubkey">(() => (candidateInput ? "pubkey" : "roll"));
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

  const { session, submission, loaded: sessionStateLoaded } = useTestSessionState(sessionPda, candidatePda);
  const status = session ? statusLabel(session.status) : null;
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [paperVerified, setPaperVerified] = useState<boolean | null>(null);

  useEffect(() => {
    setQuestions(null);
    setPaperVerified(null);
    if (!session?.contentKeyRevealed) return;
    storage
      .get(session.questionsUri)
      .then((ciphertext) => decryptPaper(ciphertext, new Uint8Array(session.questionsDecryptionKey)))
      .then(async (plaintext) => {
        const computed = await sha256(plaintext);
        setPaperVerified(bytesEqual(computed, new Uint8Array(session.questionsContentHash)));
        setQuestions(JSON.parse(new TextDecoder().decode(plaintext)) as Question[]);
      })
      .catch((err) => log(`error: failed to load question paper: ${describeError(err)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately keyed off
    // contentKeyRevealed (flips once, then stable) instead of `session` itself: the
    // 2s poll in useTestSessionState hands back a brand-new `session` object every
    // tick even when nothing changed, and depending on the whole object here would
    // reset+refetch (visibly blinking this section) every 2 seconds forever.
  }, [session?.contentKeyRevealed, log]);

  const { connection } = useConnection();
  const [provenance, setProvenance] = useState<Provenance>(null);
  const [verified, setVerified] = useState<boolean | null>(null);
  const [computedHex, setComputedHex] = useState<string | null>(null);

  useEffect(() => {
    setProvenance(null);
    if (!sessionPda) return;
    connection
      .getSignaturesForAddress(sessionPda, { limit: 1000 })
      .then((sigs) => {
        if (sigs.length === 0) return;
        // Newest-first; the oldest entry is the account's creation transaction.
        const oldest = sigs[sigs.length - 1];
        setProvenance({ signature: oldest.signature, blockTime: oldest.blockTime ?? null });
      })
      .catch(() => {
        // Best-effort provenance -- the hash check below is the real proof.
      });
  }, [sessionPda, connection]);

  useEffect(() => {
    setVerified(null);
    setComputedHex(null);
    if (!session?.keyRevealed) return;
    const table = session.revealedAnswerKey.map((q) => q.accepted.map((a) => new Uint8Array(a)));
    const salt = new Uint8Array(session.salt);
    answerKeyCommitment(table, salt).then((computed) => {
      setComputedHex(toHex(computed));
      setVerified(bytesEqual(computed, new Uint8Array(session.answerKeyCommitment)));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed off keyRevealed
    // (flips once, then stable), not `session` -- see the identical note above.
  }, [session?.keyRevealed]);

  const [classResults, setClassResults] = useState<ClassResultRow[] | null>(null);
  const [classResultsLoading, setClassResultsLoading] = useState(false);

  // Extracted from the effect below (not just called from it) so
  // `handleReclaim` can re-run it after successfully removing a student --
  // otherwise a removed no-show would keep showing in the table until an
  // unrelated re-render happened to fire this effect again.
  const refreshClassResults = useCallback(() => {
    if (!sessionPda || !session || status !== "completed") return;
    setClassResultsLoading(true);
    return listRegistrations(sessionPda)
      .then(async (roster) => {
        const candidates = await Promise.all(
          roster.map(async (entry) => {
            const kp = await deriveStudentKeypair(sessionPda, entry.rollNumber);
            return {
              rollNumber: entry.rollNumber,
              name: entry.name,
              cnicHash: entry.cnicHash,
              submission: submissionPda(sessionPda, kp.publicKey),
            };
          })
        );
        const submissions = await readOnlyProgram.account.candidateSubmission.fetchMultiple(
          candidates.map((c) => c.submission)
        );
        const rows: ClassResultRow[] = candidates
          .map((c, i) => {
            const sub = submissions[i] as { score: number; scored: boolean } | null;
            return {
              rollNumber: c.rollNumber,
              name: c.name,
              cnicHash: c.cnicHash,
              score: sub?.scored ? sub.score : null,
              questionCount: session.questionCount,
              scored: !!sub?.scored,
              hasSubmission: sub !== null,
            };
          })
          .sort((a, b) => a.rollNumber - b.rollNumber);
        setClassResults(rows);
      })
      .catch((err) => log(`error: ${describeError(err)}`))
      .finally(() => setClassResultsLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed off the derived
    // `status` string (changes rarely, stable once "completed"), not `session` -- see
    // the identical note above.
  }, [sessionPda, status, log]);

  useEffect(() => {
    setClassResults(null);
    refreshClassResults();
  }, [refreshClassResults]);

  const isAuthority = !!session && !!publicKey && session.authority.equals(publicKey);
  const [reclaimingRoll, setReclaimingRoll] = useState<number | null>(null);

  /**
   * Removes a no-show's registration and recovers the SOL spent on them:
   * the funding transferred into their exam wallet at registration time
   * (the bulk of it, `STUDENT_FUND_LAMPORTS`), plus the tiny rent locked in
   * their `StudentRegistration`/`CnicMarker` accounts, which `removeStudent`
   * already reclaims on its own.
   *
   * Two independent operations, run in an order that fails safe: the fund
   * recovery first, since it needs nothing this row will lose access to; if
   * it fails, nothing else has changed and it's safe to just try again.
   * `removeStudent` runs second and needs the creator's actual signature
   * (on-chain `has_one = authority`) -- if *that* half fails after funds
   * were already recovered, the roll number stays on the roster (still
   * correctly showing "not scored yet") rather than silently vanishing
   * along with money that didn't actually come back.
   */
  const handleReclaim = async (row: ClassResultRow) => {
    if (!sessionPda || !anchorWallet || !publicKey) {
      log("error: connect the test's authority wallet first");
      return;
    }
    if (
      !window.confirm(
        `Remove roll number ${row.rollNumber} (${row.name}) and recover their unused exam funds?\n\n` +
          `This is for no-shows only -- students who registered but never took the exam. It unregisters them ` +
          `permanently (their roll number and CNIC become free to register again) and cannot be undone.`
      )
    ) {
      return;
    }
    setReclaimingRoll(row.rollNumber);
    try {
      const recoveredLamports = await reclaimNoShowFunds(sessionPda, row.rollNumber, publicKey);
      try {
        const program = programFor(anchorWallet);
        await program.methods
          .removeStudent(row.rollNumber)
          .accountsPartial({
            testSession: sessionPda,
            registration: rosterPda(sessionPda, row.rollNumber),
            cnicMarker: cnicMarkerPda(sessionPda, row.cnicHash),
          })
          .rpc();
        const recoveredSol = (recoveredLamports / 1_000_000_000).toFixed(4);
        log(
          recoveredLamports > 0
            ? `removed roll number ${row.rollNumber} (${row.name}) and recovered ${recoveredSol} SOL`
            : `removed roll number ${row.rollNumber} (${row.name}) -- no unused funds were left to recover`
        );
      } catch (err) {
        // Funds already moved even though this half failed -- say so
        // explicitly rather than leaving the creator to wonder whether the
        // SOL actually came back.
        log(
          `error: recovered ${(recoveredLamports / 1_000_000_000).toFixed(4)} SOL from roll number ${row.rollNumber}, ` +
            `but could not remove the registration itself: ${describeError(err)}. Their roll number is still on the roster.`
        );
      }
      refreshClassResults();
    } catch (err) {
      log(`error: could not recover roll number ${row.rollNumber}'s unused funds: ${describeError(err)}`);
    } finally {
      setReclaimingRoll(null);
    }
  };

  const handleDownloadClassResults = () => {
    if (!classResults || !sessionPda) return;
    const csv = toCsv(classResults);
    downloadBlob(
      new Blob([csv], { type: "text/csv;charset=utf-8;" }),
      `decexam-results-${sessionPda.toBase58().slice(0, 8)}.csv`
    );
  };

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Results</h2>
        <p className="hint error">that's not a valid test pubkey</p>
      </section>
    );
  }

  const rollNumber = parseRoll(rollInput);

  return (
    <>
      <section className="card">
        <h2>Results</h2>
        <div className="results-toolbar">
          <div className="results-test-id">
            <span className="kv-key">Test</span>
            <CopyableMono value={sessionPda.toBase58()} />
          </div>
          <Tabs
            tabs={[
              { key: "roll", label: "By roll number" },
              { key: "pubkey", label: "By pubkey" },
            ]}
            active={searchMode}
            onChange={(key) => setSearchMode(key as "roll" | "pubkey")}
          />
          {searchMode === "roll" ? (
            <input
              value={rollInput}
              onChange={(e) => setSearchParams(e.target.value ? { roll: e.target.value } : {})}
              placeholder="roll number"
              type="number"
              min={1}
            />
          ) : (
            <input
              value={candidateInput}
              onChange={(e) => setSearchParams(e.target.value ? { candidate: e.target.value } : {})}
              placeholder="candidate pubkey"
            />
          )}
        </div>

        {resolving && <p className="hint">looking up...</p>}
        {!resolving && rollNumber !== null && !registration && (
          <p className="hint error">Roll number {rollNumber} isn't registered for this test.</p>
        )}
        {registration && (
          <p className="hint">
            {registration.name} (Roll No. {registration.rollNumber})
          </p>
        )}
      </section>

      {status !== "completed" && (
        <section className="card">
          <p>Results aren't available yet -- waiting for the answer key to be revealed (status: {status ?? "..."}).</p>
        </section>
      )}

      {status === "completed" && candidatePda && (
        <section className="card">
          <h2>Your score</h2>
          {!sessionStateLoaded ? (
            <p className="hint">looking up your submission...</p>
          ) : !submission ? (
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
              <div className="table-scroll table-cards">
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Question</th>
                      <th>Your answer</th>
                      <th>Correct answer</th>
                      <th>Result</th>
                    </tr>
                  </thead>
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
                          <td data-label="#">Q{i + 1}</td>
                          <td data-label="Question">{q.prompt}</td>
                          <td data-label="Your answer">{describeRawAnswer(q, raw)}</td>
                          {/* Only shown where it teaches something: on a
                              correct row it would just repeat the cell to
                              its left. */}
                          <td data-label="Correct answer">
                            {correct ? (
                              <span className="hint">--</span>
                            ) : (
                              <span className="results-correct-answer">{describeAcceptedAnswers(q, accepted)}</span>
                            )}
                          </td>
                          <td data-label="Result">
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

      {status === "completed" && (
        <section className="card">
          <div className="card-header-row">
            <h2>Class results</h2>
            {!classResultsLoading && classResults && classResults.length > 0 && (
              <button type="button" className="icon-button" onClick={handleDownloadClassResults}>
                <Icon name="download" size={15} />
                Export CSV
              </button>
            )}
          </div>
          <p className="hint">
            Every registered student's score in one place -- no roll number needed, visible to anyone with this
            link. Download it as a single file to publish or archive.
          </p>
          {classResultsLoading && <Skeleton height={140} />}
          {!classResultsLoading && classResults && classResults.length === 0 && (
            <EmptyState icon="users" title="No students registered" description="No one was registered for this test." />
          )}
          {!classResultsLoading && classResults && classResults.length > 0 && (
            <div className="table-scroll table-cards">
              <table>
                <thead>
                  <tr>
                    <th>Roll No.</th>
                    <th>Student name</th>
                    <th>Score</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {classResults.map((r) => {
                    const pct = r.scored && r.questionCount > 0 ? (r.score ?? 0) / r.questionCount : null;
                    return (
                      <tr key={r.rollNumber}>
                        <td data-label="Roll No.">{r.rollNumber}</td>
                        <td data-label="Student name">{r.name}</td>
                        <td data-label="Score">
                          {r.scored && pct !== null ? (
                            <Badge tone={scoreTone(pct)}>
                              {r.score}/{r.questionCount} · {Math.round(pct * 100)}%
                            </Badge>
                          ) : r.hasSubmission ? (
                            <Badge tone="neutral">not scored yet</Badge>
                          ) : (
                            // Distinct from "not scored yet" -- this is a
                            // student who was registered (and funded) but
                            // never submitted anything at all, which is
                            // exactly the population "Remove & recover" below
                            // targets. Conflating the two in copy is what let
                            // a real, if rare, in-flight submission look
                            // identical to a genuine no-show.
                            <Badge tone="warning">no submission</Badge>
                          )}
                        </td>
                        <td>
                          <div className="row wrap" style={{ gap: 8 }}>
                            <Link
                              className="icon-button"
                              to={`/session/${sessionPda.toBase58()}/results?roll=${r.rollNumber}`}
                              onClick={() => {
                                // Same route, just a new `roll` query param -- the section it
                                // reveals ("Your score", with the full question-by-question
                                // breakdown) sits at the top of this same page, above the class
                                // results table. Without this the click looks like it does
                                // nothing, since whatever loads is off-screen below the fold.
                                setSearchMode("roll");
                                window.scrollTo({ top: 0, behavior: "smooth" });
                              }}
                            >
                              details
                              <Icon name="arrowRight" size={14} />
                            </Link>
                            {isAuthority && !r.hasSubmission && (
                              <button
                                type="button"
                                disabled={reclaimingRoll !== null}
                                onClick={() => handleReclaim(r)}
                              >
                                {reclaimingRoll === r.rollNumber ? "Removing..." : "Remove & recover"}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {session && (
        <section className="card">
          <h2>Verify answer key</h2>
          <div className="info-box">
            <span className="info-box-icon">
              <Icon name="info" size={18} />
            </span>
            <p>
              The answer key is committed as a one-way hash at test creation and only revealed after the exam window
              closes. The program has no instruction that can change the commitment before reveal -- this lets anyone
              independently confirm that what was revealed really is what was committed, with nothing swapped in
              between.
            </p>
          </div>
          <KeyValueList>
            <KeyValueRow label="Key revealed">
              <Badge tone={session.keyRevealed ? "success" : "neutral"}>{String(session.keyRevealed)}</Badge>
            </KeyValueRow>
            <KeyValueRow label="Commitment (sha256)">
              <CopyableMono value={toHex(session.answerKeyCommitment)} />
            </KeyValueRow>
            {provenance && (
              <KeyValueRow label="Committed at">
                <span className="mono">
                  {provenance.blockTime ? new Date(provenance.blockTime * 1000).toLocaleString() : "unknown time"}
                </span>{" "}
                <CopyableMono value={provenance.signature} head={6} tail={4} />
              </KeyValueRow>
            )}
          </KeyValueList>

          {!session.keyRevealed && (
            <p className="hint" style={{ marginTop: 12 }}>
              The commitment above is fixed and public right now -- note it down. Once the authority reveals the
              answer key after the exam ends, come back here to confirm the revealed key hashes to exactly this
              value.
            </p>
          )}

          {session.keyRevealed && (
            <>
              <div className={verified ? "verify-hero verify-hero-ok" : "verify-hero verify-hero-bad"}>
                <span className="verify-hero-icon">{verified ? "✓" : "✗"}</span>
                <div>
                  <p className="verify-hero-title">
                    {verified === null ? "Checking..." : verified ? "Verified" : "MISMATCH"}
                  </p>
                  <p className="hint" style={{ margin: 0 }}>
                    {verified === null
                      ? "recomputing the commitment from the revealed key..."
                      : verified
                        ? "sha256(revealed key || salt) matches the commitment made before the test started."
                        : "the revealed key does not hash to the pre-test commitment -- do not trust these results."}
                  </p>
                </div>
              </div>
              <KeyValueList>
                <KeyValueRow label="Salt">
                  <CopyableMono value={toHex(session.salt)} />
                </KeyValueRow>
                <KeyValueRow label="Recomputed hash">
                  {computedHex ? <CopyableMono value={computedHex} /> : <span className="mono">...</span>}
                </KeyValueRow>
              </KeyValueList>

              {questions && (
                <div className="table-scroll table-cards" style={{ marginTop: 14 }}>
                  <table>
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Question</th>
                        <th>Accepted answer(s)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {questions.map((q, i) => (
                        <tr key={i}>
                          <td data-label="#">Q{i + 1}</td>
                          <td data-label="Question">{q.prompt}</td>
                          <td className="mono" data-label="Accepted answer(s)">
                            {session.revealedAnswerKey[i]?.accepted.map((a) => toHex(a)).join(" or ")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {session?.contentKeyRevealed && paperVerified !== null && (
        <section className="card">
          <h2>Verify question paper</h2>
          <div className="info-box">
            <span className="info-box-icon">
              <Icon name="info" size={18} />
            </span>
            <p>
              The question paper's plaintext hash was committed at test creation, long before candidates could see
              it. This recomputes sha256 of the decrypted paper and checks it against that commitment, proving
              nothing was swapped in between.
            </p>
          </div>
          <div className={paperVerified ? "verify-hero verify-hero-ok" : "verify-hero verify-hero-bad"}>
            <span className="verify-hero-icon">{paperVerified ? "✓" : "✗"}</span>
            <div>
              <p className="verify-hero-title">{paperVerified ? "Verified" : "MISMATCH"}</p>
              <p className="hint" style={{ margin: 0 }}>
                {paperVerified
                  ? "sha256(decrypted question paper) matches the commitment made before the test started."
                  : "the decrypted question paper does not hash to the pre-test commitment -- do not trust these results."}
              </p>
            </div>
          </div>
        </section>
      )}

    </>
  );
}
