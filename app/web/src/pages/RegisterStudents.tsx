import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import * as anchor from "@coral-xyz/anchor";
import bs58 from "bs58";
import { Keypair, PublicKey } from "@solana/web3.js";
import { useAnchorWallet, useWallet } from "@solana/wallet-adapter-react";
import { useLog } from "../log";
import { usePoll } from "../usePoll";
import {
  connection,
  describeError,
  programFor,
  readOnlyProgram,
  sendBatch,
  simulateChunk,
  statusLabel,
  type BatchProgress,
} from "../solana";
import type { TestSessionAccount } from "../hooks";
import {
  cnicMarkerPda,
  hashCnic,
  listRegistrations,
  lookupRegistrationsByCnic,
  normalizeCnic,
  rosterPda,
  MAX_STUDENT_NAME_LEN,
  type StudentRegistrationAccount,
} from "../rollNumber";
import { STUDENT_FUND_LAMPORTS } from "../fundingConfig";
import { fetchTestUsage } from "../creatorApi";
import { estimateRegistrationCost } from "../rentEstimate";
import { loadAllCnics, saveCnic } from "../cnicStore";
import { clearPendingBatch, loadPendingBatch, savePendingBatch, type PendingBatch } from "../pendingBatchStore";
import { buildCsv, parseCsv } from "../csv";
import { downloadBlob } from "../certificateImage";
import { printResultSheet } from "../shareResults";
import EmptyState from "../components/EmptyState";

/**
 * One student's printable admit slip after a successful registration --
 * the raw exam key (see registerStudent's `candidate`) is generated fresh
 * in this browser for each student, right here, and is never sent
 * anywhere: not to the server, not even to the on-chain program (only its
 * *public* key is). Printing this slip is the only durable copy that will
 * ever exist -- losing it before it's printed/saved means the student has
 * to be registered again under a new roll number.
 */
type PrintableSlip = { rollNumber: number; name: string; secretKeyBase58: string };

type StudentEntry = { name: string; cnic: string };

const EMPTY_ENTRY: StudentEntry = { name: "", cnic: "" };

/** What the Register button's progress area is currently showing. */
type RegisterProgress = { phase: string; note?: string; batch?: BatchProgress };

/**
 * Roughly how many registerStudent instructions fit in one 1232-byte
 * transaction -- each creates three brand-new accounts, so the account-keys
 * table, not the instruction count, is the binding constraint. Used only to
 * *preview* the transaction count and fee before anything is built; the real
 * count comes from the packer inside sendBatch.
 */
const STUDENTS_PER_TX_ESTIMATE = 4;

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

/**
 * Live batch progress. A 150-student registration is ~38 transactions over
 * a minute or more; previously the only feedback was a disabled button,
 * which made a working batch and a hung one look identical.
 */
function BatchProgressPanel({ progress }: { progress: RegisterProgress }) {
  const batch = progress.batch;
  const pct = batch && batch.totalChunks > 0 ? Math.round(((batch.landed + batch.failed) / batch.totalChunks) * 100) : 0;

  let headline = progress.note ?? "Working...";
  if (progress.phase === "signing" && batch) {
    // Naming the transaction count up front is the single most reassuring
    // thing to show: a wallet asking to sign 38 transactions looks alarming
    // until you know it's one approval covering the whole roster.
    headline = `Approve once in your wallet -- this one approval covers all ${batch.totalChunks} transaction${
      batch.totalChunks === 1 ? "" : "s"
    }.`;
  } else if (batch && (progress.phase === "sending" || progress.phase === "confirming")) {
    headline = `Registered ${batch.landedItems} of ${batch.totalItems} students -- ${batch.landed} of ${batch.totalChunks} transactions confirmed.`;
  }

  return (
    <div className="batch-progress" role="status" aria-live="polite">
      <p style={{ margin: 0 }}>{headline}</p>
      {batch && batch.totalChunks > 0 && progress.phase !== "signing" && (
        <div className="batch-progress-track" aria-hidden="true">
          <div className="batch-progress-fill" style={{ width: `${pct}%` }} />
        </div>
      )}
      <p className="hint" style={{ margin: 0 }}>
        Keep this tab open. Your progress is saved, so you can finish later if something interrupts it.
      </p>
    </div>
  );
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
  const [progress, setProgress] = useState<RegisterProgress | null>(null);
  const [resumable, setResumable] = useState<PendingBatch | null>(null);
  const [session, setSession] = useState<TestSessionAccount | null>(null);
  const [printableSlips, setPrintableSlips] = useState<PrintableSlip[] | null>(null);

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

  /**
   * Refuses a batch the wallet can't pay for, naming the shortfall and how
   * many students *are* affordable. Without this an underfunded batch is
   * indistinguishable from a network failure: the transactions are accepted
   * by the RPC, never processed by a validator, and surface minutes later as
   * a generic timeout.
   */
  const assertCanAfford = async (payer: PublicKey, entries: StudentEntry[]) => {
    const txCount = Math.ceil(entries.length / STUDENTS_PER_TX_ESTIMATE);
    const cost = estimateRegistrationCost(
      entries.map((s) => s.name.length),
      STUDENT_FUND_LAMPORTS,
      txCount
    );
    const balance = await connection.getBalance(payer);
    if (balance >= cost.totalLamports) return cost;

    const perStudent = cost.totalLamports / entries.length;
    const affordable = Math.max(0, Math.floor(balance / perStudent));
    throw new Error(
      `this batch needs about ${cost.totalSol.toFixed(3)} SOL ` +
        `(${(cost.fundingLamports / 1e9).toFixed(3)} to fund student wallets, ` +
        `${(cost.rentLamports / 1e9).toFixed(3)} account rent, plus fees), but the wallet holds ` +
        `${(balance / 1e9).toFixed(3)} SOL. Fund it with about ` +
        `${((cost.totalLamports - balance) / 1e9).toFixed(3)} more SOL, or register about ${affordable} ` +
        `student(s) at a time. Nothing was registered.`
    );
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

  const handlePrintSlips = () => {
    printResultSheet(session?.name ? `${session.name}-exam-keys` : "exam-keys");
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
    try {
      const program = programFor(anchorWallet);
      const cnicHashes = await Promise.all(toRegister.map((s) => hashCnic(s.cnic)));

      // --- Reconcile against the chain BEFORE building anything. ---
      // registerStudent creates a CnicMarker PDA with `init`, so re-registering
      // someone fails the entire transaction they're batched into, taking ~5
      // innocent students down with them. Skipping anyone already on-chain is
      // what makes clicking Register twice safe, and is the only thing that
      // breaks the retry cascade a wrongly-reported failure used to cause.
      setProgress({ phase: "preparing", note: "Checking who's already registered..." });
      const existing = await lookupRegistrationsByCnic(sessionPda, cnicHashes);
      const pending = toRegister
        .map((s, i) => ({ ...s, cnicHash: cnicHashes[i], prior: existing[i] }))
        .filter((s) => !s.prior.registered);
      const alreadyDone = toRegister.filter((_, i) => existing[i].registered);

      // Repair any localStorage divergence an earlier partial failure left:
      // these students are on-chain but their plaintext ID may never have been
      // saved (or saved under a roll number they didn't end up with).
      for (let i = 0; i < toRegister.length; i++) {
        const roll = existing[i].rollNumber;
        if (existing[i].registered && roll !== null) saveCnic(sessionPda, roll, toRegister[i].cnic);
      }

      if (pending.length === 0) {
        setStudents([EMPTY_ENTRY]);
        setEditingIndex(null);
        clearPendingBatch(sessionPda);
        log(`all ${toRegister.length} student(s) are already registered -- nothing to do`);
        await refreshNow();
        return;
      }

      // Roll numbers come from a *fresh* roster read, not the polled `roster`
      // state -- a stale read there is exactly how two clicks could hand out
      // the same starting roll number.
      const freshRoster = await listRegistrations(sessionPda);

      // Free-tier student cap -- client-side only, and deliberately so:
      // this whole page makes zero other /api/* calls (registration is
      // pure on-chain), and the on-chain program itself has no concept
      // of tiers, so there is no real server hook point here at all.
      // This can be bypassed by a sufficiently determined actor calling
      // the program directly, same as every other on-chain-permissionless
      // limitation already accepted elsewhere in this app -- it stops the
      // normal UI from letting it happen by accident, nothing more.
      // fetchTestUsage returns null for any test with no recorded tier
      // (paid, or created before this feature shipped) -- null means no
      // cap, exactly the right behavior for both cases.
      const usage = await fetchTestUsage(sessionPda.toBase58()).catch(() => null);
      if (usage?.maxStudents != null && freshRoster.length + pending.length > usage.maxStudents) {
        const room = Math.max(0, usage.maxStudents - freshRoster.length);
        log(
          `error: this test is on the Free plan, capped at ${usage.maxStudents} students -- ${freshRoster.length} already registered, room for ${room} more. Upgrade to Standard or Extended to register more.`
        );
        return;
      }

      const startRoll = freshRoster.length > 0 ? Math.max(...freshRoster.map((r) => r.rollNumber)) + 1 : 1;

      // Each student gets a real keypair generated right here, in this
      // browser -- not derived from anything public (see rollNumber.ts's
      // removed deriveStudentKeypair, and its own security note on why
      // that was a guessable shared secret). Only the public key is ever
      // sent anywhere (on-chain, as `candidate`); the secret key exists
      // solely in this tab's memory until it's printed on that student's
      // admit slip below, then it's gone. Registering also funds this
      // fresh keypair from this connected wallet, in the SAME instruction
      // (register_student's fund_lamports arg + candidate account -- folded
      // in on-chain rather than sent as a second, separate transfer
      // instruction, so a batch fits twice as many students per
      // transaction). This is the only funding path -- there's no
      // self-registration and no shared treasury/relay fallback.
      const generatedKeys = pending.map(() => Keypair.generate());
      const instructions = await Promise.all(
        pending.map(async (s, i) => {
          const rollNumber = startRoll + i;
          return program.methods
            .registerStudent(rollNumber, s.name, Array.from(s.cnicHash), new anchor.BN(STUDENT_FUND_LAMPORTS))
            .accounts({ testSession: sessionPda, candidate: generatedKeys[i].publicKey })
            .instruction();
        })
      );

      // --- Fail fast, before the wallet popup. ---
      // Simulating one representative transaction turns "nothing confirmed for
      // three minutes" into an immediate, specific reason (underfunded payer,
      // registration closed, bad instruction). It proves the instruction shape
      // is valid; it can't prove the *last* chunk succeeds, since the payer
      // drains as the batch runs -- hence the separate affordability check.
      setProgress({ phase: "preparing", note: "Checking cost and simulating..." });
      await assertCanAfford(publicKey, pending);
      let unitsPerItem: number | undefined;
      try {
        const probe = instructions.slice(0, Math.min(3, instructions.length));
        const { unitsConsumed } = await simulateChunk(probe, publicKey);
        if (unitsConsumed > 0) unitsPerItem = Math.ceil(unitsConsumed / probe.length);
      } catch (simErr) {
        throw new Error(`this batch would fail on-chain: ${describeError(simErr)}`);
      }

      savePendingBatch(sessionPda, pending.map((s) => ({ name: s.name, cnic: s.cnic })));

      const result = await sendBatch(anchorWallet, instructions, {
        unitsPerItem,
        onProgress: (p) => setProgress({ phase: p.phase, batch: p }),
      });

      // --- The chain, not the send layer, decides who landed. ---
      // A chunk reported `unknown` (we stopped waiting) or even `failed` may
      // still have made it; re-reading CnicMarker is authoritative and also
      // resolves attribution for the CNIC store.
      setProgress({ phase: "preparing", note: "Confirming what landed..." });
      const after = await lookupRegistrationsByCnic(sessionPda, pending.map((s) => s.cnicHash));
      const landed = pending.filter((_, i) => after[i].registered);
      const missed = pending.filter((_, i) => !after[i].registered);
      for (let i = 0; i < pending.length; i++) {
        const roll = after[i].rollNumber;
        if (after[i].registered && roll !== null) saveCnic(sessionPda, roll, pending[i].cnic);
      }

      // Slips only for students who actually landed -- a missed instruction
      // never registered its generated keypair on-chain at all, so there's
      // nothing to print for it (that student gets a brand-new keypair the
      // next time this batch is retried). Keyed off `after[i].rollNumber`,
      // not the `startRoll + i` this batch requested: another batch landing
      // in between can shift what a given pending student actually ends up
      // with, same reconciliation BatchRegisterModal.tsx already relies on.
      const newSlips = pending
        .map((s, i) => ({ s, i }))
        .filter(({ i }) => after[i].registered)
        .map(({ s, i }) => ({
          rollNumber: after[i].rollNumber ?? startRoll + i,
          name: s.name,
          secretKeyBase58: bs58.encode(generatedKeys[i].secretKey),
        }));
      setPrintableSlips(newSlips.length > 0 ? newSlips : null);

      setStudents(missed.length > 0 ? missed.map((s) => ({ name: s.name, cnic: s.cnic })) : [EMPTY_ENTRY]);
      setEditingIndex(null);
      if (missed.length === 0) clearPendingBatch(sessionPda);
      else savePendingBatch(sessionPda, missed.map((s) => ({ name: s.name, cnic: s.cnic })));

      const skippedNote = alreadyDone.length > 0 ? ` (${alreadyDone.length} already registered, skipped)` : "";
      if (missed.length === 0) {
        const fundingSol = (STUDENT_FUND_LAMPORTS * landed.length) / 1_000_000_000;
        log(
          `registered ${landed.length} student(s)${skippedNote} and funded their exam wallets with ` +
            `${fundingSol.toFixed(4)} SOL total, in ${result.chunkCount} transaction${result.chunkCount === 1 ? "" : "s"} ` +
            `and one wallet approval`
        );
      } else {
        const unresolved = result.itemStatus.filter((s) => s === "unknown").length;
        log(
          `error: registered ${landed.length} of ${pending.length} student(s)${skippedNote}; ` +
            `${missed.length} did not land and remain in the list below -- click Register to retry just those. ` +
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
      {printableSlips && (
        <div className="print-only exam-key-slips">
          {printableSlips.map((slip) => (
            <div className="exam-key-slip" key={slip.rollNumber}>
              <h3>{session?.name || "Exam"} -- admit slip</h3>
              <p>
                <strong>{slip.name}</strong>
              </p>
              <p>Roll number: {slip.rollNumber}</p>
              <p className="mono" style={{ wordBreak: "break-all" }}>
                Exam key: {slip.secretKeyBase58}
              </p>
              <p className="hint">
                At exam time: go to the sign-in page, enter your name and CNIC, then paste the exam key above exactly
                when asked. Keep this slip -- it cannot be recovered if lost.
              </p>
            </div>
          ))}
        </div>
      )}

      <section className="card print-hide">
        <h2>Register students</h2>

        {!registrationOpen && (
          <div className="registration-closed" role="status">
            <strong>Registration is closed for this test.</strong>
            <p className="hint" style={{ margin: "4px 0 0" }}>
              Its status is <span className="mono">{statusLabel(session?.status)}</span>, and the on-chain program
              only accepts registrations while a test is <span className="mono">created</span> or{" "}
              <span className="mono">unlocked</span>. A test's status only ever moves forward, so this roster is
              final -- register these students on a new test instead.
            </p>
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

        {printableSlips && (
          <div className="batch-resume">
            <div>
              <strong>
                {printableSlips.length} exam key{printableSlips.length === 1 ? "" : "s"} ready to print
              </strong>
              <p className="hint" style={{ margin: "4px 0 0" }}>
                Generated in this browser and never saved anywhere -- not on our server, not on-chain. Print or save
                as PDF now and cut the slips apart. Closing or refreshing this page loses them for good; a student
                who loses their slip has to be registered again as a new roll number.
              </p>
            </div>
            <div className="row" style={{ marginBottom: 0 }}>
              <button type="button" onClick={handlePrintSlips}>
                Print exam key slips
              </button>
              <button type="button" onClick={() => setPrintableSlips(null)}>
                Dismiss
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

      <section className="card print-hide">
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

      <section className="card print-hide">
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
