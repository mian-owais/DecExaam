import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { useLog } from "../log";
import { cached } from "../chainCache";
import {
  describeError,
  fetchSessionEvents,
  type DecodedSessionEvent,
} from "../solana";
import { downloadBlob } from "../certificateImage";
import { buildCsv } from "../csv";
import { useEnsureTeacherSession } from "../teacherAuth";
import { fetchAuditLog, type AuditEntry } from "../testListingApi";
import Skeleton from "../components/Skeleton";
import EmptyState from "../components/EmptyState";

/** Anchor decodes event fields per the IDL type -- BN for i64/u64, arrays
 * for fixed-size byte fields, PublicKey objects, etc. This renders any of
 * those reasonably as a single string cell instead of "[object Object]". */
function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof PublicKey) return value.toBase58();
  if (Array.isArray(value)) {
    // A byte array (e.g. a 32-byte hash) reads better as hex than as a
    // giant bracketed list of small numbers.
    if (value.every((v) => typeof v === "number" && v >= 0 && v <= 255)) {
      return Array.from(value as number[], (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
    }
    return value.map(formatValue).join(", ");
  }
  if (typeof value === "object" && "toString" in value) return String(value);
  return String(value);
}

function formatEventData(data: Record<string, unknown>): string {
  return Object.entries(data)
    .filter(([key]) => key !== "testSession")
    .map(([key, value]) => `${key}: ${formatValue(value)}`)
    .join(", ");
}

function toCsv(events: DecodedSessionEvent[]): string {
  const header = ["Time", "Event", "Details", "Signature"];
  const body = events.map((e) => [
    e.blockTime ? new Date(e.blockTime * 1000).toLocaleString() : "unknown",
    e.name,
    formatEventData(e.data),
    e.signature,
  ]);
  return buildCsv([header, ...body]);
}

export default function AuditLog() {
  const { pda } = useParams<{ pda: string }>();
  const { log } = useLog();

  const sessionPda = useMemo(() => {
    try {
      return pda ? new PublicKey(pda) : null;
    } catch {
      return null;
    }
  }, [pda]);

  const [events, setEvents] = useState<DecodedSessionEvent[] | null>(null);
  const [loading, setLoading] = useState(false);
  const ensureTeacherSession = useEnsureTeacherSession();
  const [registrationLog, setRegistrationLog] = useState<AuditEntry[] | null>(
    null,
  );

  useEffect(() => {
    setEvents(null);
    if (!sessionPda) return;
    setLoading(true);
    // Cached: the walk behind this is ~1 signature list + up to 100
    // `getTransaction` calls, and a remount (or StrictMode's double
    // invoke) would otherwise re-pay all of it for data that only
    // changes when someone transacts against this session.
    cached(`events:${sessionPda.toBase58()}`, 60_000, () => fetchSessionEvents(sessionPda))
      .then(setEvents)
      .catch((err) => log(`error: ${describeError(err)}`))
      .finally(() => setLoading(false));
  }, [sessionPda, log]);

  useEffect(() => {
    if (!sessionPda) return;
    ensureTeacherSession()
      .then(() => fetchAuditLog(sessionPda.toBase58()))
      .then(setRegistrationLog)
      .catch(() => setRegistrationLog([]));
    // ensureTeacherSession must stay a dependency -- its identity changes
    // once the wallet adapter's auto-connect resolves a moment after this
    // page's first render, and without it here this effect would freeze on
    // whatever wallet state existed at mount (often not yet connected) and
    // never retry once the wallet actually connects.
  }, [sessionPda, ensureTeacherSession]);

  const handleDownload = () => {
    if (!events || !sessionPda) return;
    downloadBlob(
      new Blob([toCsv(events)], { type: "text/csv;charset=utf-8;" }),
      `decexam-audit-${sessionPda.toBase58().slice(0, 8)}.csv`,
    );
  };

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Audit log</h2>
        <p className="hint error">that's not a valid test pubkey</p>
      </section>
    );
  }

  return (
    <>
      <section className="card">
        <h2>Audit log</h2>
        <p className="mono">{sessionPda.toBase58()}</p>
        <p className="hint">
          Every significant on-chain event this test has emitted, reconstructed
          directly from transaction logs -- not this browser's local activity
          log. The program's own source of truth for what happened and when.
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
                  {events.map((e, i) => (
                    <tr key={`${e.signature}-${i}`}>
                      <td>
                        {e.blockTime
                          ? new Date(e.blockTime * 1000).toLocaleString()
                          : "unknown"}
                      </td>
                      <td>{e.name}</td>
                      <td>{formatEventData(e.data)}</td>
                      <td className="mono">{e.signature.slice(0, 12)}...</td>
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
          above since only the actual on-chain registration itself is a program
          event.
        </p>
        <RegistrationAuditSection entries={registrationLog} />
      </section>
    </>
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
