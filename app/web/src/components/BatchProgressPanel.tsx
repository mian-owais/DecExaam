import { useEffect, useRef, useState } from "react";
import type { RegisterProgress } from "../registrationBatch";

/**
 * Live batch progress. A 150-student registration is ~38 transactions over
 * a minute or more; without this the only feedback was a disabled button,
 * which made a working batch and a hung one look identical.
 *
 * Extracted out of RegisterStudents.tsx (where it originally lived
 * privately) once CopyFromPreviousTestPanel.tsx also needed it -- both
 * drive it off the same RegisterProgress shape runRegistrationBatch
 * reports through its onProgress callback.
 */
/** Only show a timer once a step is slow enough to be worth noticing. */
const SLOW_STEP_SECONDS = 10;

/** Seconds since the current step started, ticking once a second. */
function useStepSeconds(note: string | undefined, phase: RegisterProgress["phase"]): number {
  const [seconds, setSeconds] = useState(0);
  const startedAt = useRef(Date.now());
  useEffect(() => {
    startedAt.current = Date.now();
    setSeconds(0);
    const id = setInterval(() => setSeconds(Math.floor((Date.now() - startedAt.current) / 1000)), 1000);
    return () => clearInterval(id);
  }, [note, phase]);
  return seconds;
}

const DEFAULT_RESUME_HINT = "Keep this tab open. Your progress is saved, so you can finish later if something interrupts it.";

export default function BatchProgressPanel({
  progress,
  resumeHint = DEFAULT_RESUME_HINT,
}: {
  progress: RegisterProgress;
  /**
   * Manual/CSV entry genuinely persists an interrupted batch
   * (pendingBatchStore.ts), so the default hint is accurate there.
   * CopyFromPreviousTestPanel deliberately has no such store (see its own
   * doc comment -- re-making the same selection IS the resume path), so
   * it overrides this with wording that doesn't promise a save that
   * never happens.
   */
  resumeHint?: string;
}) {
  // Seconds on the current step, not on the whole batch. "Taking too long"
  // is unactionable feedback; "stuck on 'Reading the current roster' for
  // 90s" names the call to look at. Reset whenever the headline changes,
  // so a long batch that is progressing normally never shows a scary total.
  const elapsed = useStepSeconds(progress.note, progress.phase);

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
      <p style={{ margin: 0 }}>
        {headline}
        {elapsed >= SLOW_STEP_SECONDS && (
          <span className="hint" style={{ marginLeft: 8 }}>
            ({elapsed}s)
          </span>
        )}
      </p>
      {batch && batch.totalChunks > 0 && progress.phase !== "signing" && (
        <div className="batch-progress-track" aria-hidden="true">
          <div className="batch-progress-fill" style={{ width: `${pct}%` }} />
        </div>
      )}
      <p className="hint" style={{ margin: 0 }}>
        {resumeHint}
      </p>
    </div>
  );
}
