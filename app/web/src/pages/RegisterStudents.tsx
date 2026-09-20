import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { useAnchorWallet, useWallet } from "@solana/wallet-adapter-react";
import { useLog } from "../log";
import { usePoll } from "../usePoll";
import { describeError, programFor, readOnlyProgram, statusLabel } from "../solana";
import type { TestSessionAccount } from "../hooks";
import {
  cnicMarkerPda,
  hashCnic,
  listRegistrations,
  normalizeCnic,
  rosterPda,
  toHex,
  MAX_STUDENT_NAME_LEN,
  type StudentRegistrationAccount,
} from "../rollNumber";
import { runRegistrationBatch, STUDENTS_PER_TX_ESTIMATE, type RegisterProgress } from "../registrationBatch";
import { STUDENT_FUND_LAMPORTS } from "../fundingConfig";
import { estimateRegistrationCost } from "../rentEstimate";
import { loadAllCnics, saveCnic } from "../cnicStore";
import { clearPendingBatch, loadPendingBatch, savePendingBatch, type PendingBatch } from "../pendingBatchStore";
import { buildCsv, parseCsv } from "../csv";
import { downloadBlob } from "../certificateImage";
import EmptyState from "../components/EmptyState";
import BatchProgressPanel from "../components/BatchProgressPanel";
import CopyFromPreviousTestPanel from "../components/CopyFromPreviousTestPanel";

type StudentEntry = { name: string; cnic: string };

const EMPTY_ENTRY: StudentEntry = { name: "", cnic: "" };

/**
 * The only two states `register_student` accepts -- see the `require!` at
 * the top of programs/decexam/src/instructions/register_student.rs, which
 * throws `RegistrationClosed` (6020) otherwise. The status flow is
 * one-directional (Created -> Unlocked -> Ended -> Completed) with no
 * instruction that moves it back, so once a test ends its roster is final
 * and no amount of retrying will change that.
 */
const REGISTERABLE_STATUSES = ["created", "unlocked"];

function isRegistrationOpen(session: TestSessionAccount | null): boolean {
  // Unknown (not loaded / fetch failed) is treated as open: the on-chain
  // require! is the real gate, and a transient RPC failure shouldn't lock
  // a creator out of registering.
  if (!session) return true;
  return REGISTERABLE_STATUSES.includes(statusLabel(session.status).toLowerCase());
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

/** Strips dashes from a CNIC as entered/uploaded, so what's stored and shown
 *  is always plain digits (e.g. "42101-1234567-1" -> "4210112345671"). */
function stripCnicDashes(cnic: string): string {
  return cnic.replace(/-/g, "");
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
    const cnic = stripCnicDashes(row[1]?.trim() ?? "");
    if (!name && !cnic) continue;
    if (!name || !cnic) {
      skipped.push(name || cnic || "(blank)");
      continue;
    }
    if (name.length > MAX_STUDENT_NAME_LEN) {
      skipped.push(name);
      continue;
    }
    entries.push({ name, cnic });
  }
  return { entries, skipped };
}

export default function RegisterStudents() {
  const navigate = useNavigate();
  const { pda } = useParams<{ pda: string }>();
  const sessionPda = useMemo(() => {
    try {
      return pda ? new PublicKey(pda) : null;
    } catch {
      return null;
    }
  }, [pda]);

  const { publicKey } = useWallet();
  const anchorWallet = useAnchorWallet();
  const { log } = useLog();
  const [busy, setBusy] = useState(false);
  const [students, setStudents] = useState<StudentEntry[]>([EMPTY_ENTRY]);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [roster, setRoster] = useState<StudentRegistrationAccount[]>([]);
  const [localCnics, setLocalCnics] = useState<Record<number, string>>({});
  const [progress, setProgress] = useState<RegisterProgress | null>(null);
  const [resumable, setResumable] = useState<PendingBatch | null>(null);
  const [session, setSession] = useState<TestSessionAccount | null>(null);

  /** Awaitable roster refresh -- callers that must not re-enable the
   *  Register button until roll numbers are current need to await this. */
  const refreshNow = useCallback(async () => {
    if (!sessionPda) return;
    // Both in one round-trip's worth of latency. The session fetch is a
    // single getAccountInfo, far cheaper than the getProgramAccounts scan
    // it rides along with, and it's what tells us whether registration is
    // still open at all.
    const [rosterResult, sessionResult] = await Promise.allSettled([
      listRegistrations(sessionPda),
      readOnlyProgram.account.testSession.fetch(sessionPda),
    ]);
    if (rosterResult.status === "fulfilled") setRoster(rosterResult.value);
    else log(`error: failed to load roster: ${describeError(rosterResult.reason)}`);
    // A failed session fetch leaves `session` as-is rather than nulling it:
    // isRegistrationOpen treats null as "open", so clobbering a known-Ended
    // status on a transient RPC blip would re-enable a button that can only
    // fail.
    if (sessionResult.status === "fulfilled") {
      setSession(sessionResult.value as unknown as TestSessionAccount);
    }
    setLocalCnics(loadAllCnics(sessionPda));
  }, [sessionPda, log]);

  const refresh = useCallback(() => {
    void refreshNow();
  }, [refreshNow]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // listRegistrations is a getProgramAccounts scan -- the most
  // credit-expensive call this app makes. It used to run on a raw 4s
  // setInterval that was neither visibility-gated nor paused during a
  // registration batch, so it competed with the batch's own RPC budget for
  // minutes at a time. 15s, hidden-tab-gated, and off entirely while busy.
  usePoll(refresh, 15_000, !busy);

  useEffect(() => {
    if (sessionPda) setResumable(loadPendingBatch(sessionPda));
  }, [sessionPda]);

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Register students</h2>
        <p className="hint error">that's not a valid test pubkey</p>
      </section>
    );
  }

  const nextRollNumber = roster.length > 0 ? Math.max(...roster.map((r) => r.rollNumber)) + 1 : 1;
  const registrationOpen = isRegistrationOpen(session);

  // Pure computation from what's typed -- no RPC, so it can update live as
  // rows are added. The real transaction count comes from the packer at
  // send time; this is a preview so the cost isn't a surprise at the popup.
  const validEntries = students.filter((s) => s.name.trim() && s.cnic.trim());
  const costPreview =
    validEntries.length > 0
      ? {
          ...estimateRegistrationCost(
            validEntries.map((s) => s.name.trim().length),
            STUDENT_FUND_LAMPORTS,
            Math.ceil(validEntries.length / STUDENTS_PER_TX_ESTIMATE)
          ),
          txCount: Math.ceil(validEntries.length / STUDENTS_PER_TX_ESTIMATE),
        }
      : null;

  const updateEntry = (i: number, patch: Partial<StudentEntry>) =>
    setStudents((ss) => ss.map((s, si) => (si === i ? { ...s, ...patch } : s)));
  const addRow = () => setStudents((ss) => [...ss, EMPTY_ENTRY]);
  const removeRow = (i: number) => {
    setStudents((ss) => ss.filter((_, si) => si !== i));
    // Row indices shift after a removal -- a stale index would otherwise
    // point at a different row than the one that was actually being edited.
    setEditingIndex(null);
  };

  const handleDownloadTemplate = () => {
    const csv = buildCsv([["Name", "CNIC"]]);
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
      setStudents((ss) => [...ss.filter((s) => s.name.trim() || s.cnic.trim()), ...entries]);
      log(`loaded ${entries.length} student(s) from file -- review below, then click Register`);
      if (skipped.length > 0) {
        log(`error: skipped ${skipped.length} row(s) missing a name/CNIC or over ${MAX_STUDENT_NAME_LEN} characters: ${skipped.join(", ")}`);
      }
    } catch (err) {
      log(`error: ${describeError(err)}`);
    }
  };

  const handleResume = () => {
    if (!resumable) return;
    setStudents(resumable.entries.map((e) => ({ name: e.name, cnic: e.cnic })));
    setEditingIndex(null);
    setResumable(null);
    log(`restored ${resumable.entries.length} unregistered student(s) -- click Register to finish`);
  };

  const handleDiscardResume = () => {
    if (sessionPda) clearPendingBatch(sessionPda);
    setResumable(null);
  };

  const handleRegister = async () => {
    if (!anchorWallet || !publicKey) {
      log("error: connect a wallet first");
      return;
    }
    const toRegister = students
      .map((s) => ({ name: s.name.trim(), cnic: stripCnicDashes(s.cnic.trim()) }))
      .filter((s) => s.name || s.cnic);
    if (toRegister.length === 0) {
      log("error: add at least one student");
      return;
    }
    const incomplete = toRegister.find((s) => !s.name || !s.cnic);
    if (incomplete) {
      log(`error: "${incomplete.name || incomplete.cnic}" is missing a name or CNIC`);
      return;
    }
    const tooLong = toRegister.find((s) => s.name.length > MAX_STUDENT_NAME_LEN);
    if (tooLong) {
      log(`error: "${tooLong.name}" exceeds ${MAX_STUDENT_NAME_LEN} characters`);
      return;
    }
    // Catch an obvious mistake before it wastes a transaction: the program
    // rejects a duplicate CNIC anyway (CnicMarker's PDA uniqueness), but
    // that fails the whole batch it's in -- easy to spot client-side first.
    const seenCnics = new Map<string, string>();
    for (const s of toRegister) {
      const normalized = normalizeCnic(s.cnic);
      const dupe = seenCnics.get(normalized);
      if (dupe) {
        log(`error: "${dupe}" and "${s.name}" have the same CNIC -- each student needs a unique one`);
        return;
      }
      seenCnics.set(normalized, s.name);
    }

    setBusy(true);
    setProgress(null);
    // Plaintext CNIC lookup by hash-hex -- runRegistrationBatch only ever
    // deals in {name, cnicHash}, so this is what lets the manual-entry
    // path still cache plaintext locally (cnicStore.ts) and resume a
    // crashed batch (pendingBatchStore.ts) by plaintext CNIC, neither of
    // which the shared core knows or needs to know anything about.
    const cnicByHashHex = new Map<string, string>();
    try {
      const candidates = await Promise.all(
        toRegister.map(async (s) => {
          const cnicHash = await hashCnic(s.cnic);
          cnicByHashHex.set(toHex(cnicHash), s.cnic);
          return { name: s.name, cnicHash };
        })
      );

      const outcome = await runRegistrationBatch(
        anchorWallet,
        sessionPda,
        candidates,
        (p) => setProgress(p),
        (pending) =>
          savePendingBatch(
            sessionPda,
            pending.map((c) => ({ name: c.name, cnic: cnicByHashHex.get(toHex(c.cnicHash)) ?? "" }))
          )
      );

      // Repair any localStorage divergence an earlier partial failure left:
      // these students are on-chain but their plaintext ID may never have
      // been saved (or saved under a roll number they didn't end up with).
      for (const a of outcome.alreadyRegistered) {
        if (a.rollNumber !== null) saveCnic(sessionPda, a.rollNumber, cnicByHashHex.get(toHex(a.cnicHash)) ?? "");
      }

      if (outcome.sendResult === null) {
        setStudents([EMPTY_ENTRY]);
        setEditingIndex(null);
        clearPendingBatch(sessionPda);
        log(`all ${toRegister.length} student(s) are already registered -- nothing to do`);
        await refreshNow();
        return;
      }

      for (const l of outcome.landed) {
        if (l.rollNumber !== null) saveCnic(sessionPda, l.rollNumber, cnicByHashHex.get(toHex(l.cnicHash)) ?? "");
      }

      const missedEntries = outcome.missed.map((c) => ({ name: c.name, cnic: cnicByHashHex.get(toHex(c.cnicHash)) ?? "" }));
      setStudents(missedEntries.length > 0 ? missedEntries : [EMPTY_ENTRY]);
      setEditingIndex(null);
      if (missedEntries.length === 0) clearPendingBatch(sessionPda);
      else savePendingBatch(sessionPda, missedEntries);

      const skippedNote = outcome.alreadyRegistered.length > 0 ? ` (${outcome.alreadyRegistered.length} already registered, skipped)` : "";
      const result = outcome.sendResult;
      if (outcome.missed.length === 0) {
        const fundingSol = (STUDENT_FUND_LAMPORTS * outcome.landed.length) / 1_000_000_000;
        log(
          `registered ${outcome.landed.length} student(s)${skippedNote} and funded their exam wallets with ` +
            `${fundingSol.toFixed(4)} SOL total, in ${result.chunkCount} transaction${result.chunkCount === 1 ? "" : "s"} ` +
            `and one wallet approval`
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

  const handleRemove = async (r: StudentRegistrationAccount) => {
    if (!anchorWallet || !publicKey) {
      log("error: connect a wallet first");
      return;
    }
    setBusy(true);
    try {
      const program = programFor(anchorWallet);
      // Explicit, not auto-resolved: cnic_marker's PDA depends on
      // `registration.cnic_hash`, an on-chain account field the client
      // can't derive without an extra fetch that Anchor's account
      // resolution doesn't reliably do here (same reasoning as
      // `scoreCandidate`'s accountsPartial above) -- we already have
      // `cnicHash` from the roster row in hand, so just use it directly.
      await program.methods
        .removeStudent(r.rollNumber)
        .accountsPartial({
          testSession: sessionPda,
          registration: rosterPda(sessionPda, r.rollNumber),
          cnicMarker: cnicMarkerPda(sessionPda, r.cnicHash),
        })
        .rpc();
      log(`removed roll number ${r.rollNumber} (${r.name})`);
      refresh();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCloseSession = async () => {
    if (!anchorWallet || !publicKey) {
      log("error: connect a wallet first");
      return;
    }
    if (
      !window.confirm(
        "Close this test permanently? This can't be undone -- the test account is deleted and its rent refunded to you. Any registered students/submissions/certificates are left orphaned, not deleted."
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const program = programFor(anchorWallet);
      await program.methods.closeSession().accounts({ testSession: sessionPda }).rpc();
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
          Download the template, add one student's name and CNIC per row in a spreadsheet app, save, then upload it
          here -- rows load into the list below for a final check before you click Register.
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
              {students.map((s, i) => {
                // A blank row (nothing typed yet) always stays in edit mode --
                // otherwise adding a row would show an empty, un-clickable
                // read-only row with nothing to click "Edit" on. Everything
                // else (typed manually or loaded from a CSV) renders as plain
                // text until explicitly clicked into -- 100+ rows of live
                // `<input>`s was the actual "unwieldy to review" problem this
                // replaces; a review pass over that many rows shouldn't also
                // have to fight a text cursor in every cell.
                const editing = editingIndex === i || (!s.name.trim() && !s.cnic.trim());
                return (
                  <tr key={i}>
                    <td>{nextRollNumber + i}</td>
                    {editing ? (
                      <>
                        <td>
                          <input
                            value={s.name}
                            onChange={(e) => updateEntry(i, { name: e.target.value })}
                            placeholder="student name"
                          />
                        </td>
                        <td>
                          <input
                            value={s.cnic}
                            onChange={(e) => updateEntry(i, { cnic: stripCnicDashes(e.target.value) })}
                            placeholder="CNIC (e.g. 4210112345671)"
                          />
                        </td>
                        <td>
                          <button type="button" onClick={() => setEditingIndex(null)}>
                            Done
                          </button>
                        </td>
                      </>
                    ) : (
                      <>
                        <td>{s.name}</td>
                        <td className="mono">{s.cnic}</td>
                        <td>
                          <button type="button" onClick={() => setEditingIndex(i)}>
                            Edit
                          </button>
                        </td>
                      </>
                    )}
                    <td>
                      <button type="button" disabled={students.length <= 1} onClick={() => removeRow(i)}>
                        x
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {progress && <BatchProgressPanel progress={progress} />}

        <div className="row wrap" style={{ marginTop: 12 }}>
          <button type="button" onClick={addRow} disabled={busy || !registrationOpen}>
            + add row
          </button>
          <button disabled={busy || !publicKey || !registrationOpen} onClick={handleRegister}>
            {busy ? "Registering..." : "Register"}
          </button>
          {!busy && costPreview && (
            <span className="hint" style={{ margin: 0 }}>
              Estimated {costPreview.totalSol.toFixed(3)} SOL &middot; ~{costPreview.txCount} transaction
              {costPreview.txCount === 1 ? "" : "s"} &middot; one wallet approval
            </span>
          )}
        </div>
      </section>

      <CopyFromPreviousTestPanel
        sessionPda={sessionPda}
        destinationRoster={roster}
        registrationOpen={registrationOpen}
        busy={busy}
        setBusy={setBusy}
        onRegistered={refreshNow}
      />

      <section className="card">
        <h2>Registered students ({roster.length})</h2>
        {roster.length === 0 ? (
          <EmptyState icon="users" title="No students registered yet" description="Register students above, or share the registration link with them." />
        ) : (
          <div className="table-scroll">
            <table>
              <tbody>
                {roster.map((r) => (
                  <tr key={r.rollNumber}>
                    <td>{r.rollNumber}</td>
                    <td>{r.name}</td>
                    <td className="mono">
                      {localCnics[r.rollNumber] ?? `hash ${toHex(new Uint8Array(r.cnicHash)).slice(0, 10)}...`}
                    </td>
                    <td className="mono">
                      <Link to={`/session/${sessionPda.toBase58()}/results?roll=${r.rollNumber}`}>results</Link>
                    </td>
                    <td>
                      <button type="button" disabled={busy} onClick={() => handleRemove(r)}>
                        remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2 style={{ color: "var(--danger)" }}>Danger zone</h2>
        <p className="hint">
          Close this test permanently if it was created by mistake or was only for testing. This deletes the
          test account and refunds its rent to you -- it can't be undone. Any students already registered, or
          submissions/certificates recorded against it, are left orphaned rather than deleted.
        </p>
        <button
          type="button"
          disabled={busy || !publicKey}
          onClick={handleCloseSession}
          style={{ borderColor: "var(--danger-border)", color: "var(--danger)" }}
        >
          Close this test
        </button>
      </section>
    </>
  );
}
