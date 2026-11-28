import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useWallet } from "../evm/wallet";
import { useLog } from "../log";
import { usePoll } from "../usePoll";
import {
  assertBatchLanded,
  describeError,
  examFor,
  fetchSession,
  formatAvax,
  NATIVE_SYMBOL,
  parseSessionId,
  sendTx,
  statusLabel,
} from "../chain";
import { isLocalDev } from "../localDev";
import type { TestSessionAccount } from "../hooks";
import {
  listRegistrations,
  MAX_STUDENT_NAME_LEN,
  type StudentRegistrationAccount,
} from "../rollNumber";
import { runRegistrationBatch, STUDENTS_PER_TX_ESTIMATE, type RegisterProgress } from "../registrationBatch";
import {
  displayRoll,
  fetchRollLabels,
  saveRollLabels,
  MAX_ROLL_LABEL_LEN,
  ROLL_LABEL_RE,
  type RollLabelMap,
} from "../rollLabels";
import { parseRollInput } from "../rollLabels";
import { loadFeePerGas, studentFundWeiFor } from "../fundingConfig";
import { closeSession, removeStudents, sendCalls } from "../examInstructions";
import { deleteIssuedExamCodes } from "../examCodeStore";
import { estimateRegistrationCost } from "../gasEstimate";
import { clearPendingBatch, loadPendingBatch, savePendingBatch, type PendingBatch } from "../pendingBatchStore";
import { buildCsv, parseCsv } from "../csv";
import { useEnsureTeacherSession } from "../teacherAuth";
import { downloadBlob } from "../certificateImage";
import EmptyState from "../components/EmptyState";
import BatchProgressPanel from "../components/BatchProgressPanel";
import CopyFromPreviousTestPanel from "../components/CopyFromPreviousTestPanel";

type StudentEntry = { name: string; roll: string };

/**
 * One manual-entry row. Every cell is always editable.
 *
 * This previously rendered as read-only text until you clicked "Edit",
 * meant to stop a 100-row CSV review being a wall of live inputs. The
 * condition was `editingIndex === i || the row is blank`, and nothing set
 * `editingIndex` when you began typing into a blank row -- so the first
 * character made the row non-blank, flipped it to read-only mid-keystroke,
 * and unmounted the input from under the cursor. Entering a name meant one
 * character per click on "Edit".
 *
 * Memoised instead, which addresses the original concern properly: only
 * the row being typed in re-renders, rather than all of them on every
 * keystroke. Needs `onChange`/`onRemove` to be stable -- see the
 * `useCallback`s at their definitions.
 */
const StudentRow = memo(function StudentRow({
  index,
  entry,
  autoRoll,
  canRemove,
  onChange,
  onRemove,
}: {
  index: number;
  entry: StudentEntry;
  autoRoll: number;
  canRemove: boolean;
  onChange: (i: number, patch: Partial<StudentEntry>) => void;
  onRemove: (i: number) => void;
}) {
  return (
    <tr>
      <td>
        <input
          value={entry.roll}
          onChange={(e) => onChange(index, { roll: e.target.value })}
          placeholder={`${autoRoll} (auto)`}
          maxLength={MAX_ROLL_LABEL_LEN}
          style={{ width: 90 }}
        />
      </td>
      <td>
        <input
          value={entry.name}
          onChange={(e) => onChange(index, { name: e.target.value })}
          placeholder="student name"
        />
      </td>
      <td>
        <button type="button" disabled={!canRemove} onClick={() => onRemove(index)}>
          x
        </button>
      </td>
    </tr>
  );
});

const EMPTY_ENTRY: StudentEntry = { name: "", roll: "" };

/**
 * The only two states `registerStudents` accepts -- the contract reverts
 * with `RegistrationClosed` otherwise. The status flow is one-directional
 * (Created -> Unlocked -> Ended -> Completed) with no call that moves it
 * back, so once a test ends its roster is final and no amount of retrying
 * will change that.
 */
const REGISTERABLE_STATUSES = ["created", "unlocked"];

function isRegistrationOpen(session: TestSessionAccount | null): boolean {
  // Unknown (not loaded / fetch failed) is treated as open: the contract's
  // own check is the real gate, and a transient RPC failure shouldn't lock
  // a creator out of registering.
  if (!session) return true;
  return REGISTERABLE_STATUSES.includes(statusLabel(session.status));
}

/**
 * `removeStudent` is accepted only while the test is still Created: once
 * it is unlocked a student may already be answering, and the contract
 * reverts with `RegistrationClosed`. Unknown is treated as open, for the
 * same reason as above.
 */
function isRemovalOpen(session: TestSessionAccount | null): boolean {
  if (!session) return true;
  return statusLabel(session.status) === "created";
}

function formatAgo(timestamp: number): string {
  const minutes = Math.round((Date.now() - timestamp) / 60000);
  if (minutes < 1) return "moments ago";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** The uploaded file's header row, if present -- either wording is accepted so a re-downloaded template always round-trips. */
const NAME_HEADER_ALIASES = ["name", "student name"];

function studentsFromCsv(text: string): { entries: StudentEntry[]; skipped: string[] } {
  const rows = parseCsv(text);
  if (rows.length === 0) return { entries: [], skipped: [] };
  const firstCell = rows[0][0]?.trim().toLowerCase();
  const dataRows = NAME_HEADER_ALIASES.includes(firstCell) ? rows.slice(1) : rows;

  const entries: StudentEntry[] = [];
  const skipped: string[] = [];
  for (const row of dataRows) {
    const name = row[0]?.trim();
    const roll = row[1]?.trim() ?? "";
    if (!name) {
      if (roll) skipped.push(roll);
      continue;
    }
    if (name.length > MAX_STUDENT_NAME_LEN) {
      skipped.push(name);
      continue;
    }
    if (roll && !ROLL_LABEL_RE.test(roll)) {
      skipped.push(name);
      continue;
    }
    entries.push({ name, roll });
  }
  return { entries, skipped };
}

export default function RegisterStudents() {
  const navigate = useNavigate();
  const { pda } = useParams<{ pda: string }>();
  // The route param is still called `pda`; it holds the test's session id.
  const sessionId = useMemo(() => parseSessionId(pda), [pda]);

  const { address, signer } = useWallet();
  const { log } = useLog();
  const ensureTeacherSession = useEnsureTeacherSession();
  const [busy, setBusy] = useState(false);
  const [students, setStudents] = useState<StudentEntry[]>([EMPTY_ENTRY]);
  const [roster, setRoster] = useState<StudentRegistrationAccount[]>([]);
  const [rollLabels, setRollLabels] = useState<RollLabelMap>({});
  const [progress, setProgress] = useState<RegisterProgress | null>(null);
  const [resumable, setResumable] = useState<PendingBatch | null>(null);
  const [session, setSession] = useState<TestSessionAccount | null>(null);
  /** Roll numbers ticked for bulk removal. Roll number, not array index -- the roster reorders on every refresh. */
  const [selected, setSelected] = useState<Set<number>>(new Set());
  /** Current fee per gas in wei, for the cost preview. Null until read (or if the read failed): no preview then. */
  const [feePerGasWei, setFeePerGasWei] = useState<bigint | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadFeePerGas()
      .then((fee) => {
        if (!cancelled) setFeePerGasWei(fee);
      })
      .catch(() => {
        // Preview only -- the batch reads the fee itself when it runs.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /** Awaitable roster refresh -- callers that must not re-enable the
   *  Register button until roll numbers are current need to await this. */
  const refreshNow = useCallback(async () => {
    if (!sessionId) return;
    // All in one round-trip's worth of latency. The session read is a
    // single view call riding along with the roster read, and it's what
    // tells us whether registration is still open at all.
    const [rosterResult, sessionResult, labelsResult] = await Promise.allSettled([
      listRegistrations(sessionId),
      fetchSession(sessionId),
      // Labels are cosmetic and live in the API, which a local dev build
      // does not have.
      isLocalDev ? Promise.resolve<RollLabelMap>({}) : fetchRollLabels(sessionId),
    ]);
    if (rosterResult.status === "fulfilled") setRoster(rosterResult.value);
    else log(`error: failed to load roster: ${describeError(rosterResult.reason)}`);
    if (labelsResult.status === "fulfilled") setRollLabels(labelsResult.value ?? {});
    // A failed session fetch leaves `session` as-is rather than nulling it:
    // isRegistrationOpen treats null as "open", so clobbering a known-Ended
    // status on a transient RPC blip would re-enable a button that can only
    // fail.
    if (sessionResult.status === "fulfilled" && sessionResult.value) {
      setSession(sessionResult.value);
    }
  }, [sessionId, log]);

  const refresh = useCallback(() => {
    void refreshNow();
  }, [refreshNow]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // listRegistrations reads the whole roster (a paged view call per 200
  // students). Hidden-tab-gated, off entirely while busy so it never
  // competes with a registration batch, and at 45s: nothing here changes
  // except by the teacher's own action. Deliberately NOT routed through cached(): every mutation on
  // this page awaits refreshNow() to show its own result, and a shared TTL
  // cache would hand that call stale data right after registering someone.
  usePoll(refresh, 45_000, !busy);

  useEffect(() => {
    if (sessionId) setResumable(loadPendingBatch(sessionId));
  }, [sessionId]);

  if (!sessionId) {
    return (
      <section className="card">
        <h2>Register students</h2>
        <p className="hint error">that's not a valid test id</p>
      </section>
    );
  }

  const nextRollNumber = roster.length > 0 ? Math.max(...roster.map((r) => r.rollNumber)) + 1 : 1;
  const registrationOpen = isRegistrationOpen(session);
  const removalOpen = isRemovalOpen(session);

  // Pure computation from what's typed and the fee read on mount -- no RPC
  // per keystroke, so it can update live as rows are added. Same two
  // functions the batch's own pre-flight balance check uses, so the
  // preview and the check agree. What it covers: the AVAX forwarded to
  // each student's exam wallet, plus the gas for the registration
  // transactions. There is no rent on this chain; whatever funding a
  // student does not spend is swept back to the creator after the exam (studentIdentity.ts).
  const validEntries = students.filter((s) => s.name.trim());
  const costPreview =
    validEntries.length > 0 && feePerGasWei !== null
      ? estimateRegistrationCost(
          validEntries.length,
          studentFundWeiFor(
            { questionCount: session?.questionCount, durationSeconds: session?.durationSeconds },
            feePerGasWei
          ),
          feePerGasWei
        )
      : null;

  // useCallback with no deps (functional setState needs none) so the
  // memoised StudentRow below actually gets a stable prop and can skip
  // re-rendering -- without it every row re-renders on every keystroke,
  // which is the wall-of-inputs sluggishness the old "click Edit first"
  // gate was trying to avoid.
  const updateEntry = useCallback(
    (i: number, patch: Partial<StudentEntry>) =>
      setStudents((ss) => ss.map((s, si) => (si === i ? { ...s, ...patch } : s))),
    []
  );
  const addRow = () => setStudents((ss) => [...ss, EMPTY_ENTRY]);
  const removeRow = useCallback((i: number) => setStudents((ss) => ss.filter((_, si) => si !== i)), []);

  const handleDownloadTemplate = () => {
    const csv = buildCsv([["Name", "Roll No. (optional)"]]);
    downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8;" }), "decexam-student-names.csv");
  };

  const handleUploadCsv = async (file: File) => {
    try {
      const { entries, skipped } = studentsFromCsv(await file.text());
      if (entries.length === 0 && skipped.length === 0) {
        log("error: no rows found in that file");
        return;
      }
      // Keep anything already typed manually, drop the blank placeholder rows, append the upload.
      setStudents((ss) => [...ss.filter((s) => s.name.trim() || s.roll.trim()), ...entries]);
      log(`loaded ${entries.length} student(s) from file -- review below, then click Register`);
      if (skipped.length > 0) {
        log(`error: skipped ${skipped.length} row(s) missing a name or over ${MAX_STUDENT_NAME_LEN} characters: ${skipped.join(", ")}`);
      }
    } catch (err) {
      log(`error: ${describeError(err)}`);
    }
  };

  const handleResume = () => {
    if (!resumable) return;
    setStudents(resumable.entries.map((e) => ({ name: e.name, roll: e.roll })));
    setResumable(null);
    log(`restored ${resumable.entries.length} unregistered student(s) -- click Register to finish`);
  };

  const handleDiscardResume = () => {
    clearPendingBatch(sessionId);
    setResumable(null);
  };

  const handleRegister = async () => {
    if (!signer || !address) {
      log("error: connect a wallet first");
      return;
    }
    const toRegister = students
      .map((s) => ({ name: s.name.trim(), roll: s.roll.trim() }))
      .filter((s) => s.name || s.roll);
    if (toRegister.length === 0) {
      log("error: add at least one student");
      return;
    }
    const unnamed = toRegister.find((s) => !s.name);
    if (unnamed) {
      log(`error: the row with roll number "${unnamed.roll}" is missing a name`);
      return;
    }

    const tooLong = toRegister.find((s) => s.name.length > MAX_STUDENT_NAME_LEN);
    if (tooLong) {
      log(`error: "${tooLong.name}" exceeds ${MAX_STUDENT_NAME_LEN} characters`);
      return;
    }
    const badRoll = toRegister.find((s) => s.roll && !ROLL_LABEL_RE.test(s.roll));
    if (badRoll) {
      log(
        `error: "${badRoll.roll}" isn't a valid roll number for "${badRoll.name}" -- use up to ` +
          `${MAX_ROLL_LABEL_LEN} letters, digits, spaces or hyphens`
      );
      return;
    }
    // Catch an obvious mistake before it wastes a transaction: two rows
    // claiming the same roll number can't both register (the contract
    // rejects a taken roll), and the second one's failure takes its whole transaction --
    // and the innocent students batched alongside it -- down with it.
    const seenRolls = new Map<string, string>();
    for (const s of toRegister) {
      if (!s.roll) continue;
      const rollKey = s.roll.toLowerCase();
      const rollDupe = seenRolls.get(rollKey);
      if (rollDupe) {
        log(`error: "${rollDupe}" and "${s.name}" have the same roll number "${s.roll}" -- each needs a unique one`);
        return;
      }
      seenRolls.set(rollKey, s.name);
    }

    setBusy(true);
    try {
      const candidates = toRegister.map((s) => ({ name: s.name, ...parseRollInput(s.roll) }));

      const outcome = await runRegistrationBatch(
        signer,
        sessionId,
        candidates,
        (p) => setProgress(p),
        (pending) =>
          savePendingBatch(
            sessionId,
            pending.map((c) => ({ name: c.name, roll: c.label ?? String(c.rollNumber ?? "") }))
          ),
        // Needed to store the exam codes; cached for an hour, so normally
        // no extra wallet prompt.
        ensureTeacherSession
      );

      // Any typed roll label, for whoever ended up with a real roll number
      // this round -- landed just now, or already registered from an
      // earlier attempt. One bulk save rather than one call per student.
      // Best-effort: registration itself already succeeded on-chain, so a
      // labels-save failure is logged, not thrown -- the creator can
      // re-type the label later rather than lose the registration itself.
      const toLabel = [...outcome.landed, ...outcome.alreadyRegistered]
        .filter((c): c is typeof c & { label: string } => !!c.label)
        .map((c) => ({ rollNumber: c.rollNumber, label: c.label }));
      // A local dev build has no API to save them to; the roster then
      // simply shows the plain roll numbers.
      if (toLabel.length > 0 && !isLocalDev) {
        try {
          await saveRollLabels(sessionId, toLabel);
        } catch (err) {
          log(`error: registered, but saving roll number label(s) failed: ${describeError(err)}`);
        }
      }

      if (outcome.sendResult === null) {
        setStudents([EMPTY_ENTRY]);
        clearPendingBatch(sessionId);
        log(`all ${toRegister.length} student(s) are already registered -- nothing to do`);
        await refreshNow();
        return;
      }


      const missedEntries = outcome.missed.map((c) => ({
        name: c.name,
        roll: c.label ?? String(c.rollNumber ?? ""),
      }));
      setStudents(missedEntries.length > 0 ? missedEntries : [EMPTY_ENTRY]);
      if (missedEntries.length === 0) clearPendingBatch(sessionId);
      else savePendingBatch(sessionId, missedEntries);

      const skippedNote = outcome.alreadyRegistered.length > 0 ? ` (${outcome.alreadyRegistered.length} already registered, skipped)` : "";
      const result = outcome.sendResult;
      if (outcome.missed.length === 0) {
        const fundingWei = outcome.fundedWeiPerStudent * BigInt(outcome.landed.length);
        log(
          `registered ${outcome.landed.length} student(s)${skippedNote} and funded their exam wallets with ` +
            `${formatAvax(fundingWei)} ${NATIVE_SYMBOL} total, in ${result.chunkCount} transaction${result.chunkCount === 1 ? "" : "s"}`
        );
      } else {
        const unresolved = result.itemStatus.filter((s) => s === "unknown").length;
        const totalAttempted = outcome.landed.length + outcome.missed.length;
        log(
          `error: registered ${outcome.landed.length} of ${totalAttempted} student(s)${skippedNote}; ` +
            `${outcome.missed.length} did not land and remain in the list below -- click Register to retry just those. ` +
            (unresolved > 0
              ? `${unresolved} transaction(s) are still unconfirmed and may yet land; retrying is safe either way. `
              : "") +
            `(${describeError(result.chunkOutcomes.find((o) => o.status !== "landed")?.error)})`
        );
      }
      await refreshNow();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  /**
   * Deletes the exam codes of seats that were just removed.
   *
   * Runs after the on-chain removal, not before. The other order risks a
   * registered student with no code if the removal then fails -- someone
   * who can never sit the exam. A stale code left behind by a failed
   * delete is the lesser failure, and is reported rather than swallowed
   * because it has a real consequence: roll numbers are reused after a
   * roster is emptied, and the next occupant of that roll is handed the
   * old code.
   */
  const forgetCodes = async (rollNumbers: number[]) => {
    if (rollNumbers.length === 0) return;
    try {
      await ensureTeacherSession();
      await deleteIssuedExamCodes(sessionId, rollNumbers);
    } catch (err) {
      log(
        `error: removed on-chain, but deleting the exam code(s) for roll ${rollNumbers.join(", ")} failed -- ` +
          `${describeError(err)}. Re-register those rolls only after this is resolved, or the new student ` +
          `inherits the previous holder's code.`
      );
    }
  };

  const handleRemove = async (r: StudentRegistrationAccount) => {
    if (!signer || !address) {
      log("error: connect a wallet first");
      return;
    }
    setBusy(true);
    try {
      assertBatchLanded(
        await removeStudents(examFor(signer), sessionId, [r.rollNumber]),
        "removing the student"
      );
      log(`removed roll number ${r.rollNumber} (${r.name})`);
      await forgetCodes([r.rollNumber]);
      refresh();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  // Drop ticks for students who are no longer on the roster. The 45s poll
  // and every mutation replace this list, and a stale roll number would
  // otherwise ask the contract to remove a student who has already gone
  // -- which reverts the whole transaction it is packed into, taking
  // valid removals down with it.
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const live = new Set(roster.map((r) => r.rollNumber));
      const next = new Set([...prev].filter((n) => live.has(n)));
      return next.size === prev.size ? prev : next;
    });
  }, [roster]);

  const allSelected = roster.length > 0 && selected.size === roster.length;
  const someSelected = selected.size > 0 && !allSelected;

  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(roster.map((r) => r.rollNumber)));

  const toggleOne = (rollNumber: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(rollNumber)) next.delete(rollNumber);
      else next.add(rollNumber);
      return next;
    });

  /**
   * Removes every ticked student, 40 per transaction (`removeStudents`),
   * with one wallet approval per transaction -- so a whole class is a
   * handful of approvals rather than one per student. Each transaction is
   * all-or-nothing.
   */
  const handleRemoveSelected = async () => {
    if (!signer || !address) {
      log("error: connect a wallet first");
      return;
    }
    const targets = roster.filter((r) => selected.has(r.rollNumber));
    if (targets.length === 0) return;

    // Emptying the roster resets `nextRollNumber` to 1, so roll numbers are
    // reused. Each removal also deletes that seat's exam code, so the next
    // student registered under the roll gets a fresh code and their own new
    // submission. Worth saying out loud before, not after.
    const clearingRoster = targets.length === roster.length;
    const reuseWarning = clearingRoster
      ? "\n\nThis empties the roster, so the next student you register gets roll number 1 again, " +
        "with a new exam code. The removed students' slips stop working."
      : "";

    if (
      !window.confirm(
        `Remove ${targets.length} registered student${targets.length === 1 ? "" : "s"}? ` +
          `Each registration is deleted on-chain. The ${NATIVE_SYMBOL} already sent to fund their exam ` +
          `wallets is not returned. This can't be undone, though you can register them again ` +
          `afterwards.${reuseWarning}`
      )
    ) {
      return;
    }

    setBusy(true);
    try {
      // Does not throw for a transaction that is refused or reverts; the
      // roster read below is what says who went.
      const sendResult = await removeStudents(
        examFor(signer),
        sessionId,
        targets.map((r) => r.rollNumber)
      );

      // The chain decides who actually went, not the send layer: a chunk
      // reported `unknown` (we stopped waiting) may still have landed. Same
      // reconcile-from-chain step the registration path does.
      const after = await listRegistrations(sessionId);
      const stillThere = new Set(after.map((r) => r.rollNumber));
      const kept = targets.filter((r) => stillThere.has(r.rollNumber));
      const removedCount = targets.length - kept.length;
      // Only the seats the chain confirms are gone: a code for a student
      // who is still registered must survive.
      await forgetCodes(targets.filter((r) => !stillThere.has(r.rollNumber)).map((r) => r.rollNumber));

      if (removedCount > 0) log(`removed ${removedCount} student${removedCount === 1 ? "" : "s"}`);
      if (kept.length > 0) {
        const firstFailure = sendResult.chunkOutcomes.find((o) => o.status !== "landed")?.error;
        log(
          `error: ${kept.length} of ${targets.length} could not be removed and are still listed -- ` +
            `they stay selected, press Remove selected again to retry just those` +
            (firstFailure ? ` (${describeError(firstFailure)})` : "")
        );
      }
      // Leave the failures ticked so a retry is one click, not a re-selection.
      setSelected(new Set(kept.map((r) => r.rollNumber)));
      await refreshNow();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCloseSession = async () => {
    if (!signer || !address) {
      log("error: connect a wallet first");
      return;
    }
    if (
      !window.confirm(
        "Close this test permanently? This can't be undone -- the test is retired on-chain and its id can never be reused. Nothing is refunded. Before the test is unlocked this only works while no student is registered, so nothing is left orphaned."
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      // Authority only. Before results are published `closeSession`
      // refuses once any student is registered (`SessionHasCandidates`) or
      // the test has been unlocked (`AlreadyUnlocked`); after publication
      // it refuses until the dispute window has passed.
      await sendTx(() => sendCalls(examFor(signer), [closeSession(sessionId)]));
      log("test closed");
      navigate("/");
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="card">
        <h2>Register students</h2>

        {!registrationOpen && (
          <div className="registration-closed" role="status">
            <strong>Registration is closed for this test.</strong>
            <p className="hint" style={{ margin: "4px 0 0" }}>
              <Link to="/">Back to your tests</Link>
            </p>
          </div>
        )}

        <div className="row wrap" style={{ marginBottom: 12 }}>
          <button type="button" onClick={handleDownloadTemplate}>
            Download name template (CSV)
          </button>
          <label className="row" style={{ marginBottom: 0 }}>
            <span className="hint" style={{ margin: 0 }}>
              or upload a filled-in one:
            </span>
            <input
              type="file"
              accept=".csv,text/csv"
              disabled={busy || !registrationOpen}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleUploadCsv(file);
                e.target.value = "";
              }}
            />
          </label>
        </div>
        <p className="hint">
          Download the template, add one student's name per row (roll number optional) in a spreadsheet app, save, then upload it
          here -- rows load into the list below for a final check before you click Register. Roll number is
          optional and can be any mix of letters, digits, spaces and hyphens (e.g. "9A-07") -- leave it blank to
          have one assigned automatically.
        </p>

        {resumable && !busy && (
          <div className="batch-resume">
            <div>
              <strong>
                {resumable.entries.length} student{resumable.entries.length === 1 ? "" : "s"} still unregistered
              </strong>
              <p className="hint" style={{ margin: "4px 0 0" }}>
                From a batch started {formatAgo(resumable.startedAt)}. Anyone who did register is skipped
                automatically, so resuming can't register someone twice.
              </p>
            </div>
            <div className="row" style={{ marginBottom: 0 }}>
              <button type="button" onClick={handleResume}>
                Resume
              </button>
              <button type="button" onClick={handleDiscardResume}>
                Discard
              </button>
            </div>
          </div>
        )}

        <div className="table-scroll">
          <table>
            <tbody>
              {students.map((s, i) => (
                <StudentRow
                  key={i}
                  index={i}
                  entry={s}
                  autoRoll={nextRollNumber + i}
                  canRemove={students.length > 1}
                  onChange={updateEntry}
                  onRemove={removeRow}
                />
              ))}
            </tbody>
          </table>
        </div>
        {progress && <BatchProgressPanel progress={progress} />}

        <div className="row wrap" style={{ marginTop: 12 }}>
          <button type="button" onClick={addRow} disabled={busy || !registrationOpen}>
            + add row
          </button>
          <button disabled={busy || !address || !registrationOpen} onClick={handleRegister}>
            {busy ? "Registering..." : "Register"}
          </button>
          {!busy && costPreview && (
            <span className="hint" style={{ margin: 0 }}>
              Estimated {formatAvax(costPreview.totalWei)} {NATIVE_SYMBOL} ({formatAvax(costPreview.fundingWei)} to
              fund student exam wallets + gas) &middot; {costPreview.transactions} transaction
              {costPreview.transactions === 1 ? "" : "s"} &middot;{" "}
              {costPreview.transactions === 1
                ? "one wallet approval"
                : `${costPreview.transactions} wallet approvals (${STUDENTS_PER_TX_ESTIMATE} students each)`}
            </span>
          )}
        </div>
      </section>

      <CopyFromPreviousTestPanel
        sessionPda={sessionId}
        destinationRoster={roster}
        registrationOpen={registrationOpen}
        busy={busy}
        setBusy={setBusy}
        onRegistered={refreshNow}
      />

      <section className="card">
        <h2>Registered students ({roster.length})</h2>
        {session !== null && roster.length > 0 && (
          <p className="hint">
            Each student needs their exam code to sit this test.{" "}
            <Link to={`/session/${sessionId}/slips`}>Print exam code slips</Link>
            {" "}— also where a lost slip is reprinted.
          </p>
        )}
        {roster.length === 0 ? (
          <EmptyState icon="users" title="No students registered yet" description="Register students above, or share the registration link with them." />
        ) : (
          <>
            <div className="roster-toolbar">
              <label className="roster-select-all">
                <input
                  type="checkbox"
                  checked={allSelected}
                  // Indeterminate is a property, not an attribute, so React
                  // cannot set it from JSX -- it needs the DOM node.
                  ref={(el) => {
                    if (el) el.indeterminate = someSelected;
                  }}
                  onChange={toggleAll}
                  disabled={busy}
                />
                Select all
              </label>
              <span className="hint">
                {selected.size > 0 ? `${selected.size} selected` : "none selected"}
              </span>
              <button
                type="button"
                className="btn-danger-ghost"
                disabled={busy || selected.size === 0 || !removalOpen}
                onClick={handleRemoveSelected}
              >
                Remove selected{selected.size > 0 ? ` (${selected.size})` : ""}
              </button>
            </div>
            {!removalOpen && (
              <p className="hint">
                Students can only be removed before the test is unlocked, so this roster can no longer shrink.
              </p>
            )}
            <div className="table-scroll">
            <table>
              <tbody>
                {roster.map((r) => (
                  <tr key={r.rollNumber}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selected.has(r.rollNumber)}
                        onChange={() => toggleOne(r.rollNumber)}
                        disabled={busy}
                        aria-label={`Select ${r.name} for removal`}
                      />
                    </td>
                    <td>{displayRoll(r.rollNumber, rollLabels)}</td>
                    <td>{r.name}</td>
                    <td className="mono">
                      <Link to={`/session/${sessionId}/results?roll=${r.rollNumber}`}>results</Link>
                    </td>
                    <td>
                      <button type="button" disabled={busy || !removalOpen} onClick={() => handleRemove(r)}>
                        remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </>
        )}
      </section>

      <section className="card">
        <h2 style={{ color: "var(--danger)" }}>Danger zone</h2>
        <p className="hint">
          Close this test permanently if it was created by mistake or was only for testing. This retires the
          test on-chain and it can't be undone; nothing is refunded (there is no rent on this chain, and gas
          already spent is spent). It only works before the test is unlocked and while no student is
          registered -- remove them above first -- or, once results are published, after the dispute window.
        </p>
        <button
          type="button"
          disabled={busy || !address}
          onClick={handleCloseSession}
          style={{ borderColor: "var(--danger-border)", color: "var(--danger)" }}
        >
          Close this test
        </button>
      </section>
    </>
  );
}
