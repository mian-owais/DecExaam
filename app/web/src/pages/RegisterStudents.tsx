import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import * as anchor from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { useAnchorWallet, useWallet } from "@solana/wallet-adapter-react";
import { useLog } from "../log";
import { describeError, programFor, sendInBatches } from "../solana";
import {
  cnicMarkerPda,
  deriveStudentKeypair,
  hashCnic,
  listRegistrations,
  normalizeCnic,
  rosterPda,
  MAX_STUDENT_NAME_LEN,
  type StudentRegistrationAccount,
} from "../rollNumber";
import { STUDENT_FUND_LAMPORTS } from "../fundingConfig";
import { loadAllCnics, saveCnic } from "../cnicStore";
import { buildCsv, parseCsv } from "../csv";
import { downloadBlob } from "../certificateImage";

type StudentEntry = { name: string; cnic: string };

const EMPTY_ENTRY: StudentEntry = { name: "", cnic: "" };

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

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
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

  const refresh = useCallback(() => {
    if (!sessionPda) return;
    listRegistrations(sessionPda)
      .then(setRoster)
      .catch((err) => log(`error: failed to load roster: ${describeError(err)}`));
    setLocalCnics(loadAllCnics(sessionPda));
  }, [sessionPda, log]);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, 4000);
    return () => clearInterval(interval);
  }, [refresh]);

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Register students</h2>
        <p className="hint error">that's not a valid session pubkey</p>
      </section>
    );
  }

  const nextRollNumber = roster.length > 0 ? Math.max(...roster.map((r) => r.rollNumber)) + 1 : 1;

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
    try {
      const program = programFor(anchorWallet);
      const startRoll = nextRollNumber;
      const cnicHashes = await Promise.all(toRegister.map((s) => hashCnic(s.cnic)));
      // Registering also funds each student's derived exam keypair (see
      // rollNumber.ts's deriveStudentKeypair/studentIdentity.ts) directly
      // from this connected wallet, in the SAME instruction (register_student's
      // fund_lamports arg + candidate account -- folded in on-chain rather
      // than sent as a second, separate transfer instruction, so a batch
      // fits twice as many students per transaction). This is the only
      // funding path -- there's no self-registration and no shared
      // treasury/relay fallback.
      const instructions = await Promise.all(
        toRegister.map(async (s, i) => {
          const rollNumber = startRoll + i;
          const { publicKey: studentPubkey } = await deriveStudentKeypair(sessionPda, rollNumber);
          return program.methods
            .registerStudent(rollNumber, s.name, Array.from(cnicHashes[i]), new anchor.BN(STUDENT_FUND_LAMPORTS))
            .accounts({ testSession: sessionPda, candidate: studentPubkey })
            .instruction();
        })
      );
      // Batched into as few transactions as possible: one wallet approval
      // covers every batch, not one per student.
      const batches = await sendInBatches(anchorWallet, instructions);
      toRegister.forEach((s, i) => saveCnic(sessionPda, startRoll + i, s.cnic));
      const fundingSol = (STUDENT_FUND_LAMPORTS * toRegister.length) / 1_000_000_000;
      log(
        `registered ${toRegister.length} student(s) as roll ${startRoll}-${startRoll + toRegister.length - 1} ` +
          `and funded their exam wallets with ${fundingSol.toFixed(4)} SOL total, in ${batches} signature${batches === 1 ? "" : "s"}`
      );
      setStudents([EMPTY_ENTRY]);
      setEditingIndex(null);
      refresh();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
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
        "Close this session permanently? This can't be undone -- the session account is deleted and its rent refunded to you. Any registered students/submissions/certificates are left orphaned, not deleted."
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const program = programFor(anchorWallet);
      await program.methods.closeSession().accounts({ testSession: sessionPda }).rpc();
      log("session closed");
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
        <p className="hint">
          Each name gets the next available roll number, but students never need to know it: they log in to take
          the test and view their result with the same name and CNIC entered here -- no wallet needed.
        </p>
        <p className="hint">
          Anyone who knows a registered name and CNIC can act as that student (submit answers, see their result) --
          there's no separate password. Fine for a classroom setting; don't rely on this for anything higher-stakes.
        </p>
        <p className="hint">
          The CNIC (or equivalent government ID) is never stored on-chain -- only its hash is, so the program can
          reject the same ID registering twice for this session without exposing the ID itself on a public ledger.
          The plaintext stays only in this browser, for your own physical ID check at exam time.
        </p>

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
        <div className="row wrap" style={{ marginTop: 12 }}>
          <button type="button" onClick={addRow}>
            + add row
          </button>
          <button disabled={busy || !publicKey} onClick={handleRegister}>
            Register
          </button>
        </div>
        <p className="hint" style={{ marginTop: 8 }}>
          Registering also funds each student's exam wallet from your connected wallet ({(STUDENT_FUND_LAMPORTS / 1_000_000_000).toFixed(4)} SOL per student) -- students never need a wallet of their own,
          and whatever's left over is returned once they submit.
        </p>
      </section>

      <section className="card">
        <h2>Registered students ({roster.length})</h2>
        {roster.length === 0 ? (
          <p className="hint">none yet</p>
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
                      <Link to={`/session/${sessionPda.toBase58()}/take?roll=${r.rollNumber}`}>take test</Link>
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
          Close this session permanently if it was created by mistake or was only for testing. This deletes the
          session account and refunds its rent to you -- it can't be undone. Any students already registered, or
          submissions/certificates recorded against it, are left orphaned rather than deleted.
        </p>
        <button
          type="button"
          disabled={busy || !publicKey}
          onClick={handleCloseSession}
          style={{ borderColor: "var(--danger-border)", color: "var(--danger)" }}
        >
          Close this session
        </button>
      </section>
    </>
  );
}
