import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { useLog } from "../log";
import { cached } from "../chainCache";
import {
  describeError,
  explorerUrl,
  fetchSessionEvents,
  parseSessionId,
  shortenHex,
  type DecodedSessionEvent,
} from "../chain";
import { isLocalDev } from "../localDev";
import { downloadBlob } from "../certificateImage";
import { buildCsv } from "../csv";
import { useEnsureTeacherSession } from "../teacherAuth";
import { fetchAuditLog, type AuditEntry } from "../testListingApi";
import Skeleton from "../components/Skeleton";
import EmptyState from "../components/EmptyState";

/** `fetchSessionEvents` already hands back plain values: numbers, decimal
 * strings for large integers, `0x` strings for addresses and byte fields,
 * and arrays of those. This renders any of them as a single string cell. */
function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(formatValue).join(", ");
  return String(value);
}

function formatEventData(data: Record<string, unknown>): string {
  return Object.entries(data)
    // Every event carries the session id; this page is already about one.
    .filter(([key]) => key !== "sessionId")
    .map(([key, value]) => `${key}: ${formatValue(value)}`)
    .join(", ");
}

function toCsv(events: DecodedSessionEvent[]): string {
  const header = ["Time", "Event", "Details", "Transaction"];
  const body = events.map((e) => [
    e.blockTime ? new Date(e.blockTime * 1000).toLocaleString() : "unknown",
    e.name,
    formatEventData(e.data),
    e.txHash,
  ]);
  return buildCsv([header, ...body]);
}

export default function AuditLog() {
  const { pda } = useParams<{ pda: string }>();
  const { log } = useLog();

  // The route parameter kept its name; it holds a session id now.
  const sessionId = useMemo(() => parseSessionId(pda), [pda]);

  const [events, setEvents] = useState<DecodedSessionEvent[] | null>(null);
  const [loading, setLoading] = useState(false);
  const ensureTeacherSession = useEnsureTeacherSession();
  const [registrationLog, setRegistrationLog] = useState<AuditEntry[] | null>(
    null,
  );

  useEffect(() => {
    setEvents(null);
    if (!sessionId) return;
    let cancelled = false;
    setLoading(true);
    // Cached: the walk behind this is a windowed log search from the
    // contract's deploy block, and a remount (or StrictMode's double
    // invoke) would otherwise re-pay all of it for data that only
    // changes when someone transacts against this session.
    cached(`events:${sessionId}`, 60_000, () => fetchSessionEvents(sessionId))
      .then((list) => {
        if (!cancelled) setEvents(list);
      })
      .catch((err) => {
        if (!cancelled) log(`error: ${describeError(err)}`);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, log]);

  useEffect(() => {
    if (!sessionId) return;
    // Local development has no /api backend (localDev.ts), so there is no
    // registration-request activity to ask for.
    if (isLocalDev) {
      setRegistrationLog([]);
      return;
    }
    ensureTeacherSession()
      .then(() => fetchAuditLog(sessionId))
      .then(setRegistrationLog)
      .catch(() => setRegistrationLog([]));
    // ensureTeacherSession must stay a dependency -- its identity changes
    // once the wallet adapter's auto-connect resolves a moment after this
    // page's first render, and without it here this effect would freeze on
    // whatever wallet state existed at mount (often not yet connected) and
    // never retry once the wallet actually connects.
  }, [sessionId, ensureTeacherSession]);

  const handleDownload = () => {
    if (!events || !sessionId) return;
    downloadBlob(
      new Blob([toCsv(events)], { type: "text/csv;charset=utf-8;" }),
      `decexam-audit-${sessionId.slice(0, 10)}.csv`,
    );
  };

  if (!sessionId) {
    return (
      <section className="card">
        <h2>Audit log</h2>
        <p className="hint error">that's not a valid test id</p>
      </section>
    );
  }

  return (
    <>
      <section className="card">
        <h2>Audit log</h2>
        <p className="mono" style={{ overflowWrap: "anywhere" }}>{sessionId}</p>
        <p className="hint">
          Every on-chain event this test has emitted, read directly from the
          contract's event logs -- not this browser's local activity log. The
          contract's own source of truth for what happened and when.
        </p>
        {loading && <Skeleton height={140} />}
        {!loading && events && events.length === 0 && (
          <EmptyState icon="activity" title="No events yet" description="On-chain events for this test will show up here as they happen." />
        )}
        {!loading && events && events.length > 0 && (
          <>
            <button
              type="button"
              onClick={handleDownload}
              style={{ marginBottom: 12 }}
            >
              Download as CSV
            </button>
            <div className="table-scroll">
              <table>
                <tbody>
                  {events.map((e) => (
                    <tr key={`${e.txHash}-${e.logIndex}`}>
                      <td>
                        {e.blockTime
                          ? new Date(e.blockTime * 1000).toLocaleString()
                          : "unknown"}
                      </td>
                      <td>{e.name}</td>
                      <td>{formatEventData(e.data)}</td>
                      <td className="mono" title={e.txHash}>
                        <TxLink txHash={e.txHash} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <section className="card">
        <h2>Registration request activity</h2>
        <p className="hint">
          Self-service student requests, approvals, rejections, and
          cancellations for this test -- kept separately from the on-chain log
          above since only the actual on-chain registration itself is a contract
          event.
        </p>
        <RegistrationAuditSection entries={registrationLog} />
      </section>
    </>
  );
}

/** The hash, linked to the explorer where the network has one (a local node has none). */
function TxLink({ txHash }: { txHash: string }) {
  const url = explorerUrl(txHash);
  const short = shortenHex(txHash, 10, 6);
  return url ? (
    <a href={url} target="_blank" rel="noreferrer">
      {short}
    </a>
  ) : (
    <>{short}</>
  );
}

function RegistrationAuditSection({
  entries,
}: {
  entries: AuditEntry[] | null;
}) {
  if (entries === null) return <Skeleton height={80} />;
  if (entries.length === 0)
    return (
      <p className="hint">
        no registration-request activity for this test yet.
      </p>
    );
  return (
    <div className="table-scroll">
      <table>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id}>
              <td>{new Date(e.createdAt).toLocaleString()}</td>
              <td>{e.action}</td>
              <td className="hint">{e.actorType}</td>
              <td className="mono">{e.actorId.slice(0, 12)}...</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
