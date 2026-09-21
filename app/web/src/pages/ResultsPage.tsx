import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { useAnchorWallet, useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useTestSessionState } from "../hooks";
import Badge from "../components/Badge";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import CopyableMono from "../components/CopyableMono";
import Icon from "../components/Icon";
import Tabs from "../components/Tabs";
import ClassResultSheet from "../components/ClassResultSheet";
import ShareResultsModal from "../components/ShareResultsModal";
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
import {
  DEFAULT_PASS_PERCENT,
  formatDuration,
  formatExamDate,
  formatExamDateTime,
  loadPassPercent,
  rankRows,
  savePassPercent,
  summarizeClass,
  type ClassResultRow,
  type RankedRow,
} from "../grading";
import { buildResultCsv, printResultSheet, resultSheetFilename, type ShareContext } from "../shareResults";
import { fetchTestListing, type TestListing } from "../testListingApi";
import { fetchCreatorBrand, type CreatorBrand } from "../creatorApi";
import { brandLogoUrl } from "../brandLogo";
import { cached } from "../chainCache";
import { displayRoll, fetchRollLabels, resolveRollInput, type RollLabelMap } from "../rollLabels";
import type { Question, RawAnswer } from "../questionTypes";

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

/** A `?pass=` value, if it is a sane whole percentage. */
function parsePassParam(value: string | null): number | null {
  if (value === null) return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 100 ? n : null;
}

function resolvePassPercent(passParam: string | null, sessionKey: string | null): number {
  return parsePassParam(passParam) ?? (sessionKey ? loadPassPercent(sessionKey) : DEFAULT_PASS_PERCENT);
}

/**
 * "Time taken", as far as the chain can tell.
 *
 * `CandidateSubmission.timestamps` holds, per question, the seconds since
 * `start_time` at which that answer was last written (see
 * submit_answer.rs). There is no separate "finished at" field, so the
 * largest entry -- the moment they last touched the paper -- is the
 * closest honest answer. All-zero means a submission that was locked
 * without a single answer ever being recorded, which is not a duration
 * and is reported as "--" rather than "0s".
 */
function timeTakenFrom(timestamps: unknown): number | null {
  if (!Array.isArray(timestamps) || timestamps.length === 0) return null;
  // u32 decodes to a plain number, but the account type declares BN and a
  // future IDL change could widen it -- Number() handles both.
  const seconds = timestamps.map((t) => Number(t)).filter((n) => Number.isFinite(n));
  if (seconds.length === 0) return null;
  const max = Math.max(...seconds);
  return max > 0 ? max : null;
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
  const [rollLabelMap, setRollLabelMap] = useState<RollLabelMap>({});

  useEffect(() => {
    if (!sessionPda) return;
    cached(`roll-labels:${sessionPda.toBase58()}`, 30_000, () => fetchRollLabels(sessionPda))
      .then(setRollLabelMap)
      .catch(() => {});
  }, [sessionPda]);

  useEffect(() => {
    setRegistration(null);
    setDerivedPubkey(null);
    const roll = resolveRollInput(rollInput, rollLabelMap);
    if (!sessionPda || roll === null) return;
    setResolving(true);
    Promise.all([deriveStudentKeypair(sessionPda, roll), fetchRegistration(sessionPda, roll)])
      .then(([kp, reg]) => {
        setDerivedPubkey(kp.publicKey);
        setRegistration(reg);
      })
      .catch((err) => log(`error: ${describeError(err)}`))
      .finally(() => setResolving(false));
  }, [sessionPda, rollInput, rollLabelMap, log]);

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

  /**
   * The off-chain listing (institution, class/eligibility, description).
   *
   * Best-effort and non-blocking: a test created before the listings API
   * existed, or one whose creator never filled the form in, simply has no
   * row and 404s. The sheet then falls back to the on-chain session name
   * and omits the fields it has nothing to say about, rather than
   * printing "undefined" on an official document.
   */
  const [listing, setListing] = useState<TestListing | null>(null);
  useEffect(() => {
    setListing(null);
    if (!sessionPda) return;
    let cancelled = false;
    fetchTestListing(sessionPda.toBase58())
      .then((row) => {
        if (!cancelled) setListing(row);
      })
      .catch(() => {
        // No listing for this test -- expected, not an error worth logging.
      });
    return () => {
      cancelled = true;
    };
  }, [sessionPda]);

  /**
   * The test creator's white-label branding (see fetchCreatorBrand's doc
   * comment) -- best-effort and non-blocking, same shape as the listing
   * fetch just above. Keyed on the on-chain `authority` pubkey (available
   * once `session` resolves via useTestSessionState above), NOT on the
   * listing: an unlisted, direct-registration test still has a creator
   * wallet and should still show that creator's brand.
   */
  const [brand, setBrand] = useState<CreatorBrand | null>(null);
  const authorityWallet = session?.authority.toBase58() ?? null;
  useEffect(() => {
    setBrand(null);
    if (!authorityWallet) return;
    let cancelled = false;
    cached(`creator-brand:${authorityWallet}`, 5 * 60_000, () => fetchCreatorBrand(authorityWallet))
      .then((row) => {
        if (!cancelled) setBrand(row);
      })
      .catch(() => {
        // No brand set, or the lookup failed -- the sheet falls back to
        // `institution`/DecExam either way, so this isn't worth logging.
      });
    return () => {
      cancelled = true;
    };
  }, [authorityWallet]);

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
            const sub = submissions[i] as { score: number; scored: boolean; timestamps?: unknown } | null;
            return {
              rollNumber: c.rollNumber,
              displayRoll: displayRoll(c.rollNumber, rollLabelMap),
              name: c.name,
              cnicHash: c.cnicHash,
              score: sub?.scored ? sub.score : null,
              questionCount: session.questionCount,
              scored: !!sub?.scored,
              hasSubmission: sub !== null,
              // Already in hand -- the submission accounts are fetched
              // whole, so the per-question timestamps cost no extra RPC.
              timeTakenSeconds: sub ? timeTakenFrom(sub.timestamps) : null,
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
  }, [sessionPda, status, rollLabelMap, log]);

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

  /* -------------------------------------------------------------------- */
  /* The result sheet: derived figures, exports and sharing               */
  /* -------------------------------------------------------------------- */

  const sessionKey = sessionPda?.toBase58() ?? null;

  /**
   * The pass mark in force for this sheet, in precedence order: the
   * `?pass=` parameter on the link that was opened, then whatever this
   * browser last chose for this session, then the default.
   *
   * The URL comes first so a shared sheet is the *same* sheet for
   * everyone: a teacher whose school passes at 50% shares a link, and the
   * head of department opening it sees 50% too, not this app's 40%
   * default with a different set of students marked failed. It is read
   * but never written -- the parameter is produced by `shareUrl` below
   * rather than pushed into the address bar on every change, which would
   * collide with the `roll`/`candidate` params the lookup form owns.
   */
  const passParam = searchParams.get("pass");

  const [passPercent, setPassPercent] = useState(() => resolvePassPercent(passParam, sessionKey));
  // Re-resolved when the session changes; `passParam` is deliberately not
  // a dependency, so switching the pass mark by hand isn't undone by a
  // stale value still sitting in the URL.
  useEffect(() => {
    setPassPercent(resolvePassPercent(passParam, sessionKey));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [sessionKey]);

  const handlePassPercentChange = (percent: number) => {
    setPassPercent(percent);
    if (sessionKey) savePassPercent(sessionKey, percent);
  };

  const rankedRows = useMemo(() => rankRows(classResults ?? []), [classResults]);
  const questionCount = session?.questionCount ?? 0;
  const classStats = useMemo(
    () => summarizeClass(rankedRows, passPercent, questionCount),
    [rankedRows, passPercent, questionCount]
  );

  const startTimeSeconds = session ? session.startTime.toNumber() : null;
  const examName = session?.name?.trim() || listing?.title?.trim() || "Untitled examination";

  const sheetMeta = {
    examName,
    institution: listing?.creatorOrgName?.trim() || null,
    className: listing?.eligibility?.trim() || null,
    examDateLabel: formatExamDate(startTimeSeconds),
    examDateTimeLabel: formatExamDateTime(startTimeSeconds),
    durationLabel: session ? formatDuration(session.durationSeconds.toNumber()) : "--",
    questionCount,
    brandName: brand?.brandName ?? null,
    brandLogoUrl: brandLogoUrl(brand?.brandLogoUri),
  };

  // The pass mark rides along only when it differs from the default, so
  // the common case stays a clean, memorable link.
  const shareUrl = sessionPda
    ? `${window.location.origin}/session/${sessionPda.toBase58()}/results` +
      (passPercent === DEFAULT_PASS_PERCENT ? "" : `?pass=${passPercent}`)
    : window.location.href;

  const shareContext: ShareContext = {
    examName,
    institution: sheetMeta.institution,
    className: sheetMeta.className,
    examDate: sheetMeta.examDateLabel,
    url: shareUrl,
    stats: classStats,
    passPercent,
  };

  const [shareOpen, setShareOpen] = useState(false);

  const pdfFilename = useMemo(() => {
    const iso = startTimeSeconds
      ? new Date(startTimeSeconds * 1000).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);
    return resultSheetFilename(examName, iso);
  }, [examName, startTimeSeconds]);

  const handleDownloadClassResults = () => {
    if (!classResults || !sessionPda) return;
    downloadBlob(
      new Blob([buildResultCsv(rankedRows, passPercent, questionCount)], { type: "text/csv;charset=utf-8;" }),
      `${pdfFilename}.csv`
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

  const rollNumber = resolveRollInput(rollInput, rollLabelMap);

  /**
   * A visitor who arrived with a roll number (from their dashboard, from
   * "View results" at the end of an exam, from a shared deep link) asked
   * for one student's marks, so that is what leads the page; everyone
   * else came for the class sheet. Both blocks are keyed so React
   * reorders them rather than rebuilding them -- without the keys,
   * clicking "details" on a row would tear down the sheet and lose its
   * search/filter/sort state.
   */
  const showIndividualFirst = rollInput !== "" || candidateInput !== "";

  const individualBlock = (
    <Fragment key="individual">
      <section className="card print-hide">
        <div className="card-header-row">
          <h2>Individual result</h2>
          <div className="results-test-id">
            <span className="kv-key">Test</span>
            <CopyableMono value={sessionPda.toBase58()} />
          </div>
        </div>
        <p className="hint">
          Look up one candidate's marked paper -- by the roll number printed on their admit slip, or by their exam
          wallet address.
        </p>
        <div className="results-toolbar">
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
              type="text"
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
        {!resolving && rollInput.trim() !== "" && rollNumber === null && (
          <p className="hint error">"{rollInput}" isn't registered for this test.</p>
        )}
        {!resolving && rollNumber !== null && !registration && (
          <p className="hint error">Roll number {displayRoll(rollNumber, rollLabelMap)} isn't registered for this test.</p>
        )}
        {registration && (
          <p className="hint">
            {registration.name} (Roll No. {displayRoll(registration.rollNumber, rollLabelMap)})
          </p>
        )}
      </section>

      {status === "completed" && candidatePda && (
        <section className="card print-hide">
          <h2>Marked paper</h2>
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
                          <td data-label="Question">
                            {q.imageDataUri && (
                              <img
                                src={q.imageDataUri}
                                alt=""
                                style={{ maxWidth: 160, maxHeight: 120, borderRadius: 6, display: "block", marginBottom: 6 }}
                              />
                            )}
                            {q.prompt}
                          </td>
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
    </Fragment>
  );

  const classBlock =
    status === "completed" ? (
      <ClassResultSheet
        key="class"
        sessionPda={sessionPda}
        rows={rankedRows}
        stats={classStats}
        loading={classResultsLoading && classResults === null}
        meta={sheetMeta}
        passPercent={passPercent}
        onPassPercentChange={handlePassPercentChange}
        verified={session?.keyRevealed ? verified : null}
        onShare={() => setShareOpen(true)}
        onPrint={() => printResultSheet()}
        onDownloadCsv={handleDownloadClassResults}
        isAuthority={isAuthority}
        reclaimingRoll={reclaimingRoll}
        onReclaim={(row: RankedRow) => handleReclaim(row)}
        onOpenDetails={() => {
          // Same route, just a new `roll` query param. The block it
          // reveals (the candidate's marked paper) moves above the sheet
          // once that param is set, so scrolling to the top is what puts
          // it in view; without this the click looks like it did nothing.
          setSearchMode("roll");
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
      />
    ) : (
      <section className="card print-hide" key="class">
        <h2>Class results</h2>
        <p>
          Results aren't available yet -- the class result sheet is published once the answer key has been revealed
          (status: {status ?? "..."}).
        </p>
      </section>
    );

  const ordered: ReactNode[] = showIndividualFirst
    ? [individualBlock, classBlock]
    : [classBlock, individualBlock];

  return (
    <>
      {ordered}

      {session && (
        <section className="card print-hide">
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
                          <td data-label="Question">
                            {q.imageDataUri && (
                              <img
                                src={q.imageDataUri}
                                alt=""
                                style={{ maxWidth: 160, maxHeight: 120, borderRadius: 6, display: "block", marginBottom: 6 }}
                              />
                            )}
                            {q.prompt}
                          </td>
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
        <section className="card print-hide">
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

      <ShareResultsModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        context={shareContext}
        onPrint={() => printResultSheet()}
        onDownloadPdf={() => printResultSheet(pdfFilename)}
        onDownloadCsv={handleDownloadClassResults}
      />
    </>
  );
}
