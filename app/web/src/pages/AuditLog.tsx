import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { useLog } from "../log";
import { describeError, fetchSessionEvents, type DecodedSessionEvent } from "../solana";
import { downloadBlob } from "../certificateImage";
import { buildCsv } from "../csv";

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
      return Array.from(value as number[], (b) => b.toString(16).padStart(2, "0")).join("");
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

  useEffect(() => {
    setEvents(null);
    if (!sessionPda) return;
    setLoading(true);
    fetchSessionEvents(sessionPda)
      .then(setEvents)
      .catch((err) => log(`error: ${describeError(err)}`))
      .finally(() => setLoading(false));
  }, [sessionPda, log]);

  const handleDownload = () => {
    if (!events || !sessionPda) return;
    downloadBlob(
      new Blob([toCsv(events)], { type: "text/csv;charset=utf-8;" }),
      `decexam-audit-${sessionPda.toBase58().slice(0, 8)}.csv`
    );
  };

  if (!sessionPda) {
    return (
      <section className="card">
        <h2>Audit log</h2>
        <p className="hint error">that's not a valid session pubkey</p>
      </section>
    );
  }

  return (
    <section className="card">
      <h2>Audit log</h2>
      <p className="mono">{sessionPda.toBase58()}</p>
      <p className="hint">
        Every significant on-chain event this session has emitted, reconstructed directly from transaction logs --
        not this browser's local activity log. The program's own source of truth for what happened and when.
      </p>
      {loading && <p className="hint">loading...</p>}
      {!loading && events && events.length === 0 && <p className="hint">no events found for this session yet.</p>}
      {!loading && events && events.length > 0 && (
        <>
          <button type="button" onClick={handleDownload} style={{ marginBottom: 12 }}>
            Download as CSV
          </button>
          <div className="table-scroll">
            <table>
              <tbody>
                {events.map((e, i) => (
                  <tr key={`${e.signature}-${i}`}>
                    <td>{e.blockTime ? new Date(e.blockTime * 1000).toLocaleString() : "unknown"}</td>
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
  );
}
