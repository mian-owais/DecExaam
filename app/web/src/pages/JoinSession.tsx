import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { describeError, listTestSessions, statusLabel } from "../solana";
import { cached } from "../chainCache";
import { useLog } from "../log";
import PageHeader from "../components/PageHeader";
import TestCard from "../components/TestCard";
import StatusBadge from "../components/StatusBadge";
import EmptyState from "../components/EmptyState";
import Skeleton from "../components/Skeleton";
import type { TestSessionAccount } from "../hooks";
import type { PublicKey } from "@solana/web3.js";

type Row = { pubkey: PublicKey; account: TestSessionAccount };

function formatStart(startTime: TestSessionAccount["startTime"]): string {
  const n = startTime.toNumber();
  if (!Number.isFinite(n) || n <= 0) return "unscheduled";
  return new Date(n * 1000).toLocaleString();
}

export default function JoinSession() {
  const { log } = useLog();
  const [sessions, setSessions] = useState<Row[] | null>(null);

  useEffect(() => {
    // Same cache key the creator pages use: getProgramAccounts is the
    // most expensive call the app makes, and this list is identical.
    cached("sessions", 60_000, listTestSessions)
      .then((all) =>
        setSessions(all.filter((s) => ["created", "unlocked"].includes(statusLabel(s.account.status))))
      )
      .catch((err) => log(`error: failed to load tests: ${describeError(err)}`));
  }, [log]);

  return (
    <section className="card">
      <PageHeader
        title="Join a test"
        description="Pick the test your teacher registered you for, then enter the same name and CNIC they registered you with to begin -- no wallet needed, no roll number to remember."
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
              key={s.pubkey.toBase58()}
              title={s.account.name || <span className="hint">(unnamed test)</span>}
              badge={<StatusBadge status={statusLabel(s.account.status)} />}
              meta={[`${s.account.questionCount} question(s)`, formatStart(s.account.startTime)]}
              footer={<Link to={`/session/${s.pubkey.toBase58()}/take`}>Take test</Link>}
            />
          ))}
        </div>
      )}
    </section>
  );
}
