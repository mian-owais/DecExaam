import { useEffect, useMemo, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useAnchorWallet, useWallet } from "@solana/wallet-adapter-react";
import { useLog } from "../log";
import { describeError, listTestSessions, sessionRoleFor } from "../solana";
import type { TestSessionAccount } from "../hooks";
import { listRegistrations, toHex, type StudentRegistrationAccount } from "../rollNumber";
import { runRegistrationBatch, type RegisterProgress } from "../registrationBatch";
import { STUDENT_FUND_LAMPORTS } from "../fundingConfig";
import { cached } from "../chainCache";
import BatchProgressPanel from "./BatchProgressPanel";
import EmptyState from "./EmptyState";

type Props = {
  sessionPda: PublicKey;
  /** The page's own `roster` state -- what's already registered in THIS test, used to pre-exclude overlap from the source test's roster below. */
  destinationRoster: StudentRegistrationAccount[];
  registrationOpen: boolean;
  /** Shared with the manual/CSV Register button on the same page, not a separate flag -- two concurrent registrations would each read a fresh roster and could hand out overlapping roll numbers. */
  busy: boolean;
  setBusy: (b: boolean) => void;
  /** The page's own `refreshNow` -- refetches the destination roster (and session status) after a successful copy. */
  onRegistered: () => Promise<void>;
};

const COPY_RESUME_HINT =
  "If something interrupts this, just make the same selection again and click Register -- anyone already registered is automatically skipped.";

/**
 * Registers students into `sessionPda` by copying them off one of the
 * creator's OWN other tests, instead of retyping names/CNICs.
 *
 * This works with no plaintext CNIC at all, and that's deliberate, not a
 * limitation: on-chain, `StudentRegistration.cnic_hash` is
 * `sha256(normalized_cnic)` ALONE (programs/decexam/src/instructions/
 * register_student.rs) -- the session is never mixed into the hash's
 * preimage. Session-scoping lives only in the separate `CnicMarker`
 * uniqueness PDA's *seed*, and state.rs's own doc comment on it says as
 * much: "The same ID can register again in a different session (a
 * student sitting multiple exams), since the seed includes
 * test_session." So a source test's on-chain roster already carries
 * everything a fresh registerStudent call needs (name + cnicHash) --
 * runRegistrationBatch (registrationBatch.ts) is the exact same
 * reconcile/allocate/build/send/reconcile pipeline RegisterStudents.tsx's
 * own manual-entry Register button uses, just fed candidates that arrive
 * pre-hashed instead of freshly hashed from a form field.
 */
export default function CopyFromPreviousTestPanel({
  sessionPda,
  destinationRoster,
  registrationOpen,
  busy,
  setBusy,
  onRegistered,
}: Props) {
  const { publicKey } = useWallet();
  const anchorWallet = useAnchorWallet();
  const { log } = useLog();

  const [sourceSessions, setSourceSessions] = useState<{ pubkey: PublicKey; account: TestSessionAccount }[] | null>(null);
  const [sourcePda, setSourcePda] = useState<string>("");
  const [sourceRoster, setSourceRoster] = useState<StudentRegistrationAccount[] | null>(null);
  const [loadingRoster, setLoadingRoster] = useState(false);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [progress, setProgress] = useState<RegisterProgress | null>(null);

  // Same cache key CreatorDashboard.tsx already uses for this exact
  // program-wide scan -- landing here right after the dashboard shouldn't
  // pay for a second one.
  useEffect(() => {
    if (!publicKey) {
      setSourceSessions(null);
      return;
    }
    let cancelled = false;
    cached("sessions", 60_000, listTestSessions)
      .then((all) => {
        if (cancelled) return;
        const mine = all.filter(
          (s) => sessionRoleFor(s.account, publicKey) === "authority" && !s.pubkey.equals(sessionPda)
        );
        setSourceSessions(mine);
      })
      .catch((err) => {
        if (!cancelled) log(`error: failed to load your other tests: ${describeError(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [publicKey, sessionPda, log]);

  useEffect(() => {
    setSourceRoster(null);
    setSelected(new Set());
    setSearch("");
    if (!sourcePda) return;
    let cancelled = false;
    setLoadingRoster(true);
    const pda = new PublicKey(sourcePda);
    cached(`roster:${sourcePda}`, 30_000, () => listRegistrations(pda))
      .then((rows) => {
        if (!cancelled) setSourceRoster(rows);
      })
      .catch((err) => {
        if (!cancelled) log(`error: failed to load that test's roster: ${describeError(err)}`);
      })
      .finally(() => {
        if (!cancelled) setLoadingRoster(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sourcePda, log]);

  // Pre-exclude anyone already registered in THIS test, by hash -- not
  // shown-disabled, since the common case (a brand-new test) has zero
  // overlap anyway, and this keeps "select all filtered" trivially
  // correct with nothing dead to skip.
  const destHashSet = useMemo(
    () => new Set(destinationRoster.map((r) => toHex(new Uint8Array(r.cnicHash)))),
    [destinationRoster]
  );
  const eligible = useMemo(
    () => (sourceRoster ?? []).filter((r) => !destHashSet.has(toHex(new Uint8Array(r.cnicHash)))),
    [sourceRoster, destHashSet]
  );
  const alreadyInDestCount = (sourceRoster?.length ?? 0) - eligible.length;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? eligible.filter((r) => r.name.toLowerCase().includes(q)) : eligible;
  }, [eligible, search]);

  const toggle = (rollNumber: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(rollNumber)) next.delete(rollNumber);
      else next.add(rollNumber);
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelected((prev) => new Set([...prev, ...filtered.map((r) => r.rollNumber)]));
  };

  const clearSelection = () => setSelected(new Set());

  const sourceName = sourceSessions?.find((s) => s.pubkey.toBase58() === sourcePda)?.account.name.trim() || "that test";

  const handleCopyRegister = async () => {
    if (!anchorWallet || !publicKey) {
      log("error: connect a wallet first");
      return;
    }
    const rows = eligible.filter((r) => selected.has(r.rollNumber));
    if (rows.length === 0) {
      log("error: select at least one student to copy");
      return;
    }

    setBusy(true);
    setProgress(null);
    try {
      const candidates = rows.map((r) => ({ name: r.name, cnicHash: Uint8Array.from(r.cnicHash) }));
      const outcome = await runRegistrationBatch(anchorWallet, sessionPda, candidates, (p) => setProgress(p));

      if (outcome.sendResult === null) {
        log(`all ${rows.length} selected student(s) are already registered in this test -- nothing to do`);
        setSelected(new Set());
        await onRegistered();
        return;
      }

      // Only what didn't land stays selected, so a partial failure is a one-click retry.
      const missedRollNumbers = new Set(
        outcome.missed.map((m) => rows.find((r) => toHex(Uint8Array.from(r.cnicHash)) === toHex(m.cnicHash))?.rollNumber).filter((n): n is number => n !== undefined)
      );
      setSelected(missedRollNumbers);

      const skippedNote = outcome.alreadyRegistered.length > 0 ? ` (${outcome.alreadyRegistered.length} already registered, skipped)` : "";
      const result = outcome.sendResult;
      if (outcome.missed.length === 0) {
        const fundingSol = (STUDENT_FUND_LAMPORTS * outcome.landed.length) / 1_000_000_000;
        log(
          `registered ${outcome.landed.length} student(s) from "${sourceName}"${skippedNote} and funded their exam ` +
            `wallets with ${fundingSol.toFixed(4)} SOL total, in ${result.chunkCount} transaction${
              result.chunkCount === 1 ? "" : "s"
            } and one wallet approval`
        );
      } else {
        const unresolved = result.itemStatus.filter((s) => s === "unknown").length;
        log(
          `error: registered ${outcome.landed.length} of ${rows.length} student(s) from "${sourceName}"${skippedNote}; ` +
            `${outcome.missed.length} did not land and remain selected above -- click "Register selected" to retry ` +
            `just those. ` +
            (unresolved > 0
              ? `${unresolved} transaction(s) are still unconfirmed and may yet land; retrying is safe either way. `
              : "") +
            `(${describeError(result.chunkOutcomes.find((o) => o.status !== "landed")?.error)})`
        );
      }
      await onRegistered();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <section className="card">
      <h2>Copy from a previous test</h2>
      <p className="hint">
        Already registered these students somewhere else? Pick one of your other tests, select the ones you need
        here too, and register them without retyping anything.
      </p>

      {sourceSessions === null ? (
        <p className="hint">Loading your other tests...</p>
      ) : sourceSessions.length === 0 ? (
        <EmptyState
          icon="users"
          title="No other tests yet"
          description="Once you've created and registered students into another test, you can copy them from here."
        />
      ) : (
        <>
          <div className="reg-field" style={{ maxWidth: 420 }}>
            <label htmlFor="copy-source-test">Choose a previous test...</label>
            <select id="copy-source-test" value={sourcePda} onChange={(e) => setSourcePda(e.target.value)}>
              <option value="">Select a test...</option>
              {sourceSessions.map((s) => (
                <option key={s.pubkey.toBase58()} value={s.pubkey.toBase58()}>
                  {s.account.name.trim() || "(unnamed test)"}
                </option>
              ))}
            </select>
          </div>

          {sourcePda && loadingRoster && <p className="hint">Loading that test's roster...</p>}

          {sourcePda && !loadingRoster && sourceRoster && (
            <>
              {sourceRoster.length === 0 ? (
                <p className="hint">That test has no registered students.</p>
              ) : eligible.length === 0 ? (
                <p className="hint">
                  All {sourceRoster.length} student{sourceRoster.length === 1 ? "" : "s"} from that test are already
                  registered in this one.
                </p>
              ) : (
                <>
                  <p className="hint">
                    {eligible.length} of {sourceRoster.length} student{sourceRoster.length === 1 ? "" : "s"} shown
                    {alreadyInDestCount > 0
                      ? ` -- ${alreadyInDestCount} ${alreadyInDestCount === 1 ? "is" : "are"} already registered in this test.`
                      : "."}
                  </p>
                  <div className="row wrap" style={{ marginBottom: 8 }}>
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search by name"
                      style={{ maxWidth: 240 }}
                    />
                    <button type="button" onClick={selectAllFiltered} disabled={busy}>
                      Select all {search.trim() ? "filtered" : ""}
                    </button>
                    {selected.size > 0 && (
                      <button type="button" onClick={clearSelection} disabled={busy}>
                        Clear selection
                      </button>
                    )}
                  </div>

                  <div className="table-scroll">
                    <table>
                      <tbody>
                        {filtered.map((r) => (
                          <tr key={r.rollNumber}>
                            <td>
                              <label className="tap-target" aria-label={`Select ${r.name}`}>
                                <input
                                  type="checkbox"
                                  checked={selected.has(r.rollNumber)}
                                  disabled={busy}
                                  onChange={() => toggle(r.rollNumber)}
                                />
                              </label>
                            </td>
                            <td>{r.name}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {progress && <BatchProgressPanel progress={progress} resumeHint={COPY_RESUME_HINT} />}

                  {selected.size > 0 && (
                    <div className="bulk-action-bar">
                      <span className="selection-counter">
                        {selected.size} student{selected.size === 1 ? "" : "s"} selected
                      </span>
                      <div className="bulk-action-bar-actions">
                        <button
                          type="button"
                          disabled={busy || !publicKey || !registrationOpen}
                          onClick={handleCopyRegister}
                        >
                          {busy ? "Registering..." : `Register ${selected.size} selected student${selected.size === 1 ? "" : "s"}`}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
