import type { AuditEntry } from "../testListingApi";

const ACTION_LABEL: Record<string, string> = {
  request_submitted: "Requested to join",
  registered: "Registered on-chain",
  rejected: "Request rejected",
  cancelled: "Request cancelled",
};

/** Renders a student's own audit-log rows as a simple vertical timeline -- used by the candidate drawer. */
export default function ActivityTimeline({ entries }: { entries: AuditEntry[] }) {
  if (entries.length === 0) return <p className="hint">No activity recorded yet.</p>;
  return (
    <ul className="activity-timeline">
      {entries.map((e) => (
        <li key={e.id}>
          <span className="activity-timeline-dot" />
          <div>
            <p className="activity-timeline-action">{ACTION_LABEL[e.action] ?? e.action}</p>
            <p className="hint">{new Date(e.createdAt).toLocaleString()}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}
