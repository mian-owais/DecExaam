import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import ExamCodeSlips, { type ExamCodeSlip } from "../components/ExamCodeSlips";
import { fetchExamCodes } from "../testListingApi";
import { listRegistrations } from "../rollNumber";
import { displayRoll, fetchRollLabels } from "../rollLabels";
import { useEnsureTeacherSession } from "../teacherAuth";
import { connection, describeError } from "../solana";
import { decodeSession } from "../accountDecode";

/**
 * Prints the per-student exam code slips for one of the caller's own tests.
 *
 * Also the "I lost a slip" path, which is why it reads codes back from the
 * server rather than only being reachable straight after registration. A
 * code cannot be reissued -- it determines the wallet the student was
 * registered against, so a new one would orphan their submission -- which
 * makes reprinting the *only* recovery for a lost slip.
 *
 * Creator-only (RequireCreator in App.tsx) and double-checked server-side:
 * `GET /api/requests/exam-codes` requires a teacher-wallet session AND
 * ownership of the listing. A code is enough to sit the exam as that
 * student, so this page is a page full of credentials and is treated as one.
 */
export default function ExamCodeSlipsPage() {
  const { pda } = useParams<{ pda: string }>();
  const ensureTeacherSession = useEnsureTeacherSession();

  const sessionPda = useMemo(() => {
    try {
      return pda ? new PublicKey(pda) : null;
    } catch {
      return null;
    }
  }, [pda]);

  const [slips, setSlips] = useState<ExamCodeSlip[] | null>(null);
  const [sessionName, setSessionName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!sessionPda) return;
    setLoading(true);
    setError(null);
    try {
      await ensureTeacherSession();

      // Codes, names and labels are three independent reads; none depends
      // on another, so they run together.
      const [{ items }, roster, labels, sessionInfo] = await Promise.all([
        fetchExamCodes(sessionPda.toBase58()),
        listRegistrations(sessionPda),
        fetchRollLabels(sessionPda).catch(() => null),
        connection.getAccountInfo(sessionPda),
      ]);

      const nameByRoll = new Map(roster.map((r) => [r.rollNumber, r.name]));
      setSlips(
        items
          // A code with no registration is a seat that was reserved but
          // never landed (a failed or abandoned batch). Printing a slip
          // for it would hand a student a credential for nothing.
          .filter((i) => nameByRoll.has(i.rollNumber))
          .map((i) => ({
            rollNumber: i.rollNumber,
            displayRoll: displayRoll(i.rollNumber, labels),
            name: nameByRoll.get(i.rollNumber)!,
            code: i.code,
          }))
          .sort((a, b) => a.rollNumber - b.rollNumber)
      );
      // The real exam name, printed on every slip -- a stack of slips for
      // several exams is easy to mix up without it.
      const decoded = sessionInfo ? decodeSession(sessionInfo.data) : null;
      setSessionName(typeof decoded?.name === "string" ? decoded.name : "");
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [sessionPda, ensureTeacherSession]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!sessionPda) return <p className="hint error">That isn't a valid test address.</p>;

  return (
    <div className="page">
      <div className="no-print">
        <Link to={`/session/${pda}/register`}>← back to students</Link>
        <h1>Exam code slips</h1>
        <p className="hint">
          Each slip carries one student's exam code as text and as a QR. Print this page and hand each
          student only their own slip. Codes cannot be changed after registration, so a lost slip is
          reprinted from here rather than reissued.
        </p>
        <button type="button" onClick={() => window.print()} disabled={!slips || slips.length === 0}>
          Print slips
        </button>
        <button type="button" onClick={() => void load()} disabled={loading}>
          Refresh
        </button>
        {loading && <p className="hint">loading codes…</p>}
        {error && <p className="hint error">{error}</p>}
        {slips && slips.length === 0 && !loading && !error && (
          <p className="hint">
            No exam codes yet. They are generated when students are registered into a test created
            with the current version — older tests have no codes.
          </p>
        )}
      </div>

      {slips && slips.length > 0 && (
        <ExamCodeSlips
          sessionPda={sessionPda.toBase58()}
          sessionName={sessionName || "Exam"}
          slips={slips}
        />
      )}
    </div>
  );
}
