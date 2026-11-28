import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import StatCard from "../components/StatCard";
import EmptyState from "../components/EmptyState";
import Skeleton from "../components/Skeleton";
import Badge from "../components/Badge";
import { TileGrid, TileLink } from "../components/Tile";
import { useStudentAuth } from "../studentAuth";
import { fetchMyRequests, type MyRequest } from "../testListingApi";
import { findStudentSessions } from "../rollNumber";
import { buildTakerAttempts, scoreTone, type TakerAttempt } from "../history";
import { describeError, parseSessionId, shortenHex } from "../chain";
import type { ScorePoint } from "../components/ScoreHistoryChart";

const ScoreHistoryChart = lazy(() => import("../components/ScoreHistoryChart"));

function shorten(sessionId: string): string {
  return shortenHex(sessionId, 8, 6);
}

function formatDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** The three-way vocabulary ResultsPage's per-question table already uses -- kept identical here rather than inventing new copy for the same distinction. */
function attemptLabel(a: TakerAttempt): string {
  if (a.score !== null) return "scored";
  if (a.hasSubmission) return "not scored yet";
  return "no submission";
}

type HistoryPanelProps = {
  attempts: TakerAttempt[] | null;
  titleFor: (a: TakerAttempt) => string;
};

function HistoryStats({ attempts }: { attempts: TakerAttempt[] | null }) {
  const totals = useMemo(() => {
    if (!attempts) return null;
    const pcts = attempts
      .filter((a) => a.score !== null && a.questionCount)
      .map((a) => (a.score as number) / (a.questionCount as number));
    return {
      testsCount: attempts.length,
      certificates: attempts.filter((a) => a.certificate !== null).length,
      averagePct: pcts.length > 0 ? pcts.reduce((x, y) => x + y, 0) / pcts.length : null,
      bestPct: pcts.length > 0 ? Math.max(...pcts) : null,
    };
  }, [attempts]);

  return (
    <div className="stat-card-row">
      <StatCard icon="edit" value={totals?.testsCount ?? "..."} label="Tests taken" />
      <StatCard icon="award" tone="success" value={totals?.certificates ?? "..."} label="Certificates earned" />
      <StatCard
        icon="bar"
        tone={totals?.averagePct !== null && totals?.averagePct !== undefined ? scoreTone(totals.averagePct) : "neutral"}
        value={totals ? (totals.averagePct !== null ? `${Math.round(totals.averagePct * 100)}%` : "--") : "..."}
        label="Average score"
      />
      <StatCard
        icon="zap"
        tone="accent"
        value={totals ? (totals.bestPct !== null ? `${Math.round(totals.bestPct * 100)}%` : "--") : "..."}
        label="Best score"
      />
    </div>
  );
}

function HistoryChart({ attempts, titleFor }: HistoryPanelProps) {
  const points: ScorePoint[] = useMemo(() => {
    if (!attempts) return [];
    const scored = attempts
      .filter((a) => a.score !== null && a.questionCount)
      .slice()
      .sort((a, b) => a.sortKey - b.sortKey);
    return scored.slice(-12).map((a) => {
      const pct = (a.score as number) / (a.questionCount as number);
      const dateNote = a.certificate ? ` · certified ${formatDate(a.certificate.issuedAt)}` : "";
      return { label: titleFor(a), pct: pct * 100, detail: `${a.score}/${a.questionCount}${dateNote}`, tone: scoreTone(pct) };
    });
  }, [attempts, titleFor]);

  if (points.length === 0) {
    return <EmptyState icon="bar" title="No scores yet" description="Your first result will show up here." />;
  }
  return (
    <>
      <Suspense fallback={<Skeleton height={260} />}>
        <ScoreHistoryChart points={points} />
      </Suspense>
      {points.length === 1 && (
        <p className="hint" style={{ marginTop: 8 }}>
          One test so far -- this fills in as you take more.
        </p>
      )}
    </>
  );
}

function HistoryTable({ attempts, titleFor }: HistoryPanelProps) {
  if (attempts === null) return <Skeleton height={160} />;
  if (attempts.length === 0) {
    return <EmptyState icon="edit" title="No tests yet" description="Tests you've taken will show up here." />;
  }
  return (
    <div className="table-scroll table-cards">
      <table>
        <thead>
          <tr>
            <th>Test</th>
            <th>Date</th>
            <th>Score</th>
            <th>Certificate</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {attempts
            .slice()
            .sort((a, b) => b.sortKey - a.sortKey)
            .map((a) => {
              const pct = a.score !== null && a.questionCount ? a.score / a.questionCount : null;
              const pda = a.sessionId;
              return (
                <tr key={`${pda}-${a.rollNumber}`}>
                  <td data-label="Test">{titleFor(a)}</td>
                  <td data-label="Date" className="hint">
                    {a.certificate ? formatDate(a.certificate.issuedAt) : "--"}
                  </td>
                  <td data-label="Score">
                    {pct !== null ? (
                      <Badge tone={scoreTone(pct)}>
                        {a.score}/{a.questionCount} &middot; {Math.round(pct * 100)}%
                      </Badge>
                    ) : (
                      <Badge tone="neutral">{attemptLabel(a)}</Badge>
                    )}
                  </td>
                  <td data-label="Certificate">
                    {a.certificate ? <Badge tone="success">issued</Badge> : <span className="hint">--</span>}
                  </td>
                  <td data-label="Actions">
                    <div className="row" style={{ gap: 10 }}>
                      <Link to={`/session/${pda}/results?roll=${a.rollNumber}`}>results</Link>
                      {a.certificate && <Link to={`/session/${pda}/certificate?roll=${a.rollNumber}`}>certificate</Link>}
                    </div>
                  </td>
                </tr>
              );
            })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * A name+roll-number lookup, on demand only -- never automatic, never polled.
 * Serves two audiences from one form: the sole entry point for a
 * teacher-registered student with no persistent identity at all (no
 * cookie, no localStorage -- their only credential is the roll number
 * itself), and a secondary disclosure for an account holder who was ALSO
 * registered directly by a teacher for a test that never went through a
 * join request.
 */
function LookupForm({ onResults }: { onResults: (attempts: TakerAttempt[]) => void }) {
  const [nameInput, setNameInput] = useState("");
  const [rollInput, setRollInput] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<number | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = nameInput.trim();
    const typedRoll = rollInput.trim();
    if (!name || !typedRoll) {
      setError("enter your name and roll number");
      return;
    }
    setChecking(true);
    setError(null);
    setFound(null);
    try {
      const outcome = await findStudentSessions(name, typedRoll);
      if (!outcome.ok) {
        // Two ways to miss. The lookup starts from the roll number, so it
        // can say "nobody holds that roll number" or "somebody does, under
        // another name" -- and deliberately never which name, or which
        // other roll numbers a name is registered under.
        setError(
          outcome.reason === "no-such-roll"
            ? `Roll number "${typedRoll}" isn't registered for any open test. Check the roll number your ` +
              `teacher gave you, or ask them to register you.`
            : `Roll number "${typedRoll}" is registered, but not under the name "${name}". Check the spelling ` +
              `of your name -- it has to match what your teacher registered -- or check that the roll number is yours.`
        );
        return;
      }
      const matches = outcome.matches;
      const attempts = await buildTakerAttempts(matches);
      setFound(attempts.length);
      onResults(attempts);
    } catch (err) {
      setError(`couldn't check your registration -- ${describeError(err)}`);
    } finally {
      setChecking(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="row wrap" style={{ marginTop: 8 }}>
        <label className="sr-only" htmlFor="home-taker-name">
          Full name
        </label>
        <input
          id="home-taker-name"
          autoComplete="name"
          value={nameInput}
          onChange={(e) => setNameInput(e.target.value)}
          placeholder="full name"
        />
        <label className="sr-only" htmlFor="home-taker-roll">
          Roll number
        </label>
        <input
          id="home-taker-roll"
          value={rollInput}
          onChange={(e) => setRollInput(e.target.value)}
          placeholder="roll number (e.g. 12)"
        />
        <button type="submit" disabled={checking} className="auth-inline-submit">
          {checking && <span className="btn-spinner" aria-hidden="true" />}
          {checking ? "Checking..." : "Look up my results"}
        </button>
      </div>
      {error && (
        <p className="hint error" role="alert">
          {error}
        </p>
      )}
      {found !== null && !error && (
        <p className="hint" role="status">
          Found {found} test{found === 1 ? "" : "s"}.
        </p>
      )}
      <p className="hint" style={{ marginTop: 4 }}>
        Nothing is saved -- you'll enter these again next visit.
      </p>
    </form>
  );
}

export default function TakerHome() {
  const { student, loading } = useStudentAuth();
  const [accountAttempts, setAccountAttempts] = useState<TakerAttempt[] | null>(null);
  const [accountTitles, setAccountTitles] = useState<Map<string, string>>(new Map());
  const [lookupAttempts, setLookupAttempts] = useState<TakerAttempt[] | null>(null);

  useEffect(() => {
    if (!student) return;
    let cancelled = false;
    fetchMyRequests()
      .then(async (requests: MyRequest[]) => {
        if (cancelled) return;
        // Keyed by lowercase session id, which is what a TakerAttempt
        // carries, whatever case the server happened to store.
        const titles = new Map<string, string>();
        for (const r of requests) if (r.title) titles.set(r.testPda.toLowerCase(), r.title);
        setAccountTitles(titles);

        const approved = requests.filter(
          (r): r is MyRequest & { rollNumber: number } => r.status === "approved" && r.rollNumber !== null
        );
        // testPda comes from Postgres. A row that is not a session id on
        // this chain (anything recorded before the move) is dropped rather
        // than handed to the contract, which would reject the whole batch.
        const refs = approved.flatMap((r) => {
          const sessionId = parseSessionId(r.testPda);
          return sessionId ? [{ sessionId, rollNumber: r.rollNumber }] : [];
        });
        const attempts = await buildTakerAttempts(refs);
        if (!cancelled) setAccountAttempts(attempts);
      })
      .catch(() => {
        if (!cancelled) setAccountAttempts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [student]);

  const attempts = lookupAttempts ?? accountAttempts;
  const titleFor = (a: TakerAttempt) =>
    accountTitles.get(a.sessionId) || a.title || shorten(a.sessionId);

  if (loading) {
    return (
      <section className="card">
        <PageHeader title="Your exam history" />
        <Skeleton height={120} />
      </section>
    );
  }

  return (
    <>
      <section className="card">
        <PageHeader
          title="Your exam history"
          description={student ? `Every test ${student.fullName.split(" ")[0]} has taken on DecExam.` : "See your scores and certificates."}
        />
        <HistoryStats attempts={attempts} />
      </section>

      {!student && (
        <section className="card">
          <PageHeader title="See your results" description="Registered by a teacher for a test? Look it up by name and ID." />
          <LookupForm onResults={setLookupAttempts} />
          <p className="hint" style={{ marginTop: 12 }}>
            <Link to="/student/login">Log in</Link> or <Link to="/student/register">create a student account</Link> to keep this
            history without re-entering it every visit.
          </p>
        </section>
      )}

      {student && (
        <section className="card">
          <PageHeader
            title="Registered by a teacher for a test that isn't listed here?"
            description="Look it up by the name and ID they registered you with."
          />
          <LookupForm onResults={setLookupAttempts} />
        </section>
      )}

      <section className="card">
        <PageHeader title="Your score, test by test" />
        <HistoryChart attempts={attempts} titleFor={titleFor} />
      </section>

      <section className="card">
        <PageHeader title="Test history" />
        <HistoryTable attempts={attempts} titleFor={titleFor} />
      </section>

      <section className="card">
        <PageHeader title="Quick actions" />
        <TileGrid>
          <TileLink to="/join" icon="route" title="Browse open tests" description="Find a test to request to join." />
          {student ? (
            <TileLink to="/student/dashboard" icon="grid" title="Your student account" description="Pending requests, notifications." />
          ) : (
            <TileLink to="/student/register" icon="plus" title="Create a student account" description="Request to join tests yourself." />
          )}
          <TileLink to="/guide?role=taker" icon="route" title="Guide" description="How the taker flow works." />
        </TileGrid>
      </section>
    </>
  );
}
