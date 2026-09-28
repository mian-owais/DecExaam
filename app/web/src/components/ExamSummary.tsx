import Badge from "./Badge";
import Icon from "./Icon";

/**
 * The sticky panel beside the create-test form: what this exam currently
 * is, and what is still missing before it can be created.
 *
 * Every value here is derived from state CreateSession.tsx already holds
 * and already validates -- nothing is stored twice, so the panel cannot
 * disagree with the form or with whether the Create button is enabled.
 *
 * The readiness list is the part that earns the space. The primary action
 * sits at the bottom of a long page and disables itself when the form is
 * incomplete, which tells a creator *that* they are blocked without
 * telling them *where*; the fields at fault are often scrolled out of
 * sight. This names them.
 */
export type SummaryReadiness = {
  label: string;
  done: boolean;
};

export default function ExamSummary({
  name,
  questionCount,
  durationMinutes,
  startDateTime,
  signerCount,
  threshold,
  listed,
  readiness,
}: {
  name: string;
  questionCount: number;
  durationMinutes: number;
  startDateTime: string;
  signerCount: number;
  threshold: number;
  listed: boolean;
  readiness: SummaryReadiness[];
}) {
  const outstanding = readiness.filter((r) => !r.done);

  // The datetime-local value is already local time; parsing it back is
  // only to format it, and an incomplete one (mid-typing) must not throw.
  const start = (() => {
    const d = new Date(startDateTime);
    if (Number.isNaN(d.getTime())) return "--";
    return d.toLocaleString(undefined, {
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    });
  })();

  return (
    <aside className="card exam-summary" aria-label="Exam summary">
      <div className="exam-summary-head">
        <h3>Summary</h3>
        {/* Nothing is on chain until Create test succeeds, so the state is
            always Draft here. Stated rather than implied: a creator who
            leaves this page loses the form, and that is worth knowing. */}
        <Badge tone="neutral">Draft</Badge>
      </div>

      <dl className="exam-summary-list">
        <div>
          <dt>Name</dt>
          <dd className={name.trim() ? "" : "is-empty"}>{name.trim() || "Not set"}</dd>
        </div>
        <div>
          <dt>Questions</dt>
          <dd className={questionCount ? "" : "is-empty"}>{questionCount || "None yet"}</dd>
        </div>
        <div>
          <dt>Duration</dt>
          <dd>{durationMinutes >= 1 ? `${durationMinutes} min` : "--"}</dd>
        </div>
        <div>
          <dt>Starts</dt>
          <dd>{start}</dd>
        </div>
        <div>
          <dt>Approvals</dt>
          <dd>{signerCount > 0 ? `${threshold} of ${signerCount}` : "No signers"}</dd>
        </div>
        <div>
          <dt>Listing</dt>
          <dd>{listed ? "Open to requests" : "Private"}</dd>
        </div>
      </dl>

      <div className="exam-summary-ready">
        {outstanding.length === 0 ? (
          <p className="exam-summary-ok">
            <Icon name="check" size={14} aria-hidden="true" />
            Ready to create
          </p>
        ) : (
          <>
            <p className="hint">Before you can create this test:</p>
            <ul>
              {outstanding.map((r) => (
                <li key={r.label}>
                  <Icon name="alert" size={13} aria-hidden="true" />
                  {r.label}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </aside>
  );
}
