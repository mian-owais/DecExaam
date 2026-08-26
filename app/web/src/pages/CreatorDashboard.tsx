import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useAnchorWallet, useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import Badge from "../components/Badge";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { useLog } from "../log";
import { fetchSessionRosterStats, type SessionRosterStats } from "../rollNumber";
import { describeError, listTestSessions, programFor, statusLabel } from "../solana";
import type { TestSessionAccount } from "../hooks";
import type { PublicKey } from "@solana/web3.js";

type Row = { pubkey: PublicKey; account: TestSessionAccount };
type StatSlot = SessionRosterStats | "error" | undefined;

function badgeTone(status: string): "success" | "accent" | "neutral" {
  if (status === "unlocked") return "success";
  if (status === "completed") return "accent";
  return "neutral";
}

/**
 * The creator's own home base -- every session where the connected wallet
 * is the `authority`, across the whole program, with per-session and
 * aggregate rollup stats. `SessionDashboard.tsx` remains the place to
 * actually *run* one session; this page only exists to find it again.
 */
export default function CreatorDashboard() {
  const { publicKey } = useWallet();
  const anchorWallet = useAnchorWallet();
  const { log } = useLog();
  const [sessions, setSessions] = useState<Row[] | null>(null);
  const [stats, setStats] = useState<Record<string, StatSlot>>({});
  const [refreshTick, setRefreshTick] = useState(0);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);

  useEffect(() => {
    setSessions(null);
    setStats({});
    if (!publicKey) return;

    let cancelled = false;
    listTestSessions()
      .then((all) => {
        if (cancelled) return;
        const mine = all.filter((s) => s.account.authority.equals(publicKey));
        setSessions(mine);
        // Fired independently per session, not behind one blocking
        // Promise.all -- so the page never waits on the slowest session
        // before showing anything, and one failure only marks that row.
        mine.forEach((s) => {
          const key = s.pubkey.toBase58();
          fetchSessionRosterStats(s.pubkey)
            .then((stat) => {
              if (!cancelled) setStats((prev) => ({ ...prev, [key]: stat }));
            })
            .catch(() => {
              if (!cancelled) setStats((prev) => ({ ...prev, [key]: "error" }));
            });
        });
      })
      .catch((err) => {
        if (!cancelled) log(`error: failed to load your sessions: ${describeError(err)}`);
      });

    return () => {
      cancelled = true;
    };
  }, [publicKey, log, refreshTick]);

  const totals = useMemo(() => {
    let registered = 0;
    let certificatesIssued = 0;
    let loaded = 0;
    for (const s of sessions ?? []) {
      const stat = stats[s.pubkey.toBase58()];
      if (stat && stat !== "error") {
        registered += stat.registered;
        certificatesIssued += stat.certificatesIssued;
        loaded++;
      }
    }
    return { registered, certificatesIssued, loaded };
  }, [sessions, stats]);

  // Same closeSession call already used by RegisterStudents.tsx's "Danger
  // zone" -- surfaced here too so deleting a session doesn't require
  // opening it first. Only ever refunds the TestSession account itself
  // (`close = authority` in close_session.rs); any registered students,
  // submissions, or certificates are left orphaned, not deleted -- the
  // confirm prompt below says so explicitly whenever those counts are
  // already known for this row.
  const handleDelete = async (pubkey: PublicKey, name: string, stat: StatSlot) => {
    if (!anchorWallet) {
      log("error: connect a wallet first");
      return;
    }
    const label = name || "this session";
    const knownDetail =
      stat && stat !== "error"
        ? ` It has ${stat.registered} registered student${stat.registered === 1 ? "" : "s"} and ` +
          `${stat.certificatesIssued} issued certificate${stat.certificatesIssued === 1 ? "" : "s"} -- closing it ` +
          "won't delete those, but you won't be able to find or manage them from here again."
        : "";
    const confirmed = window.confirm(
      `Close "${label}" permanently? This can't be undone. The session account is deleted and its rent refunded ` +
        `to your wallet.${knownDetail}`
    );
    if (!confirmed) return;

    const key = pubkey.toBase58();
    setDeletingKey(key);
    try {
      const program = programFor(anchorWallet);
      await program.methods.closeSession().accounts({ testSession: pubkey }).rpc();
      setSessions((prev) => (prev ? prev.filter((s) => !s.pubkey.equals(pubkey)) : prev));
      setStats((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      log(`closed "${label}" and refunded its rent to your wallet`);
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setDeletingKey(null);
    }
  };

  if (!publicKey) {
    return (
      <section className="card">
        <h2>Your sessions</h2>
        <p className="hint">Connect a wallet to see the test sessions you've created.</p>
        <div className="row wrap" style={{ margin: "14px 0" }}>
          <WalletMultiButton />
        </div>
      </section>
    );
  }

  return (
    <>
      <section className="card">
        <h2>Your sessions</h2>
        <p className="hint">
          Every test session created by <code>{publicKey.toBase58()}</code>.
        </p>
        <button type="button" onClick={() => setRefreshTick((n) => n + 1)} style={{ marginBottom: 12 }}>
          Refresh
        </button>
        {sessions !== null && sessions.length > 0 && (
          <KeyValueList>
            <KeyValueRow label="Sessions">{sessions.length}</KeyValueRow>
            <KeyValueRow label="Students registered">
              {totals.registered}
              {totals.loaded < sessions.length && <span className="hint"> (loading...)</span>}
            </KeyValueRow>
            <KeyValueRow label="Certificates issued">
              {totals.certificatesIssued}
              {totals.loaded < sessions.length && <span className="hint"> (loading...)</span>}
            </KeyValueRow>
          </KeyValueList>
        )}
      </section>

      <section className="card">
        {sessions === null && <p className="hint">loading your sessions...</p>}
        {sessions !== null && sessions.length === 0 && (
          <p className="hint">
            No sessions found for this wallet. <Link to="/create">Create one</Link>.
          </p>
        )}
        {sessions !== null && sessions.length > 0 && (
          <div className="table-scroll">
            <table className="sessions-table">
              <colgroup>
                <col style={{ width: "34%" }} />
                <col style={{ width: "16%" }} />
                <col style={{ width: "16%" }} />
                <col style={{ width: "14%" }} />
                <col style={{ width: "20%" }} />
              </colgroup>
              <tbody>
                {sessions.map((s) => {
                  const key = s.pubkey.toBase58();
                  const stat = stats[key];
                  const status = statusLabel(s.account.status);
                  return (
                    <tr key={key}>
                      <td>{s.account.name || <span className="hint">(unnamed session)</span>}</td>
                      <td>
                        <Badge tone={badgeTone(status)}>{status}</Badge>
                      </td>
                      <td>
                        {stat === undefined ? (
                          "…"
                        ) : stat === "error" ? (
                          <span className="hint error">failed to load</span>
                        ) : (
                          `${stat.registered} registered`
                        )}
                      </td>
                      <td>{stat === undefined ? "…" : stat === "error" ? "-" : `${stat.certificatesIssued} certified`}</td>
                      <td>
                        <div className="row wrap">
                          <Link to={`/session/${key}`}>Open</Link>
                          <button
                            type="button"
                            disabled={deletingKey === key}
                            onClick={() => handleDelete(s.pubkey, s.account.name, stat)}
                            style={{ borderColor: "var(--danger-border)", color: "var(--danger)", marginLeft: 16 }}
                          >
                            {deletingKey === key ? "Closing…" : "Delete"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
