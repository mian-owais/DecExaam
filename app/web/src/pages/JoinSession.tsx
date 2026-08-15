import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { describeError, listTestSessions, statusLabel } from "../solana";
import { useLog } from "../log";
import Badge from "../components/Badge";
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
    listTestSessions()
      .then((all) =>
        setSessions(all.filter((s) => ["created", "unlocked"].includes(statusLabel(s.account.status))))
      )
      .catch((err) => log(`failed to load sessions: ${describeError(err)}`));
  }, [log]);

  return (
    <section className="card">
      <h2>Join a test</h2>
      <p className="hint">
        Pick the test session your teacher told you about, then register with your name and CNIC -- no wallet
        needed. You'll get a roll number to use every time you come back to answer questions or check your result.
      </p>

      {sessions === null && <p className="hint">loading open sessions...</p>}
      {sessions !== null && sessions.length === 0 && (
        <p className="hint">No sessions are currently open for registration. Ask your teacher for a link instead.</p>
      )}
      {sessions !== null && sessions.length > 0 && (
        <div className="table-scroll">
          <table>
            <tbody>
              {sessions.map((s) => (
                <tr key={s.pubkey.toBase58()}>
                  <td>{s.account.name || <span className="hint">(unnamed session)</span>}</td>
                  <td>{s.account.questionCount} question(s)</td>
                  <td>{formatStart(s.account.startTime)}</td>
                  <td>
                    <Badge tone={statusLabel(s.account.status) === "unlocked" ? "success" : "neutral"}>
                      {statusLabel(s.account.status)}
                    </Badge>
                  </td>
                  <td>
                    <Link to={`/session/${s.pubkey.toBase58()}/join`}>Register</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
