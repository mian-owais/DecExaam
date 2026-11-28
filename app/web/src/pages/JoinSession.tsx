import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { describeError, listTestSessions, statusLabel, type SessionEntry } from "../chain";
import { cached } from "../chainCache";
import { useLog } from "../log";
import PageHeader from "../components/PageHeader";
import TestCard from "../components/TestCard";
import StatusBadge from "../components/StatusBadge";
import EmptyState from "../components/EmptyState";
import Skeleton from "../components/Skeleton";
import type { TestSessionAccount } from "../hooks";

function formatStart(startTime: TestSessionAccount["startTime"]): string {
  const n = startTime;
  if (!Number.isFinite(n) || n <= 0) return "unscheduled";
  return new Date(n * 1000).toLocaleString();
}

export default function JoinSession() {
  const { log } = useLog();
  const [sessions, setSessions] = useState<SessionEntry[] | null>(null);

  useEffect(() => {
    // Same cache key the creator pages use: the list is identical, so one
    // read serves whichever page asks first.
    cached<SessionEntry[]>("sessions", 60_000, listTestSessions)
      .then((all) =>
        setSessions(all.filter((s) => ["created", "unlocked"].includes(statusLabel(s.account.status))))
      )
      .catch((err) => log(`error: failed to load tests: ${describeError(err)}`));
  }, [log]);

  return (
    <section className="card">
      <PageHeader
        title="Join a test"
        description="Pick the test your teacher registered you for, then enter the same name and roll number they registered you with to begin -- no wallet needed."
      />

      {sessions === null && <Skeleton height={140} />}
      {sessions !== null && sessions.length === 0 && (
        <EmptyState
          icon="users"
          title="No tests open right now"
          description="Ask your teacher for a direct link instead."
        />
      )}
      {sessions !== null && sessions.length > 0 && (
        <div className="test-card-grid">
          {sessions.map((s) => (
            <TestCard
              key={s.sessionId}
              title={s.account.name || <span className="hint">(unnamed test)</span>}
              badge={<StatusBadge status={statusLabel(s.account.status)} />}
              meta={[`${s.account.questionCount} question(s)`, formatStart(s.account.startTime)]}
              footer={<Link to={`/session/${s.sessionId}/take`}>Take test</Link>}
            />
          ))}
        </div>
      )}
    </section>
  );
}
