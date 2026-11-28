import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useWallet } from "../evm/wallet";
import WalletConnectButton from "../components/WalletConnectButton";
import { isLocalDev } from "../localDev";
import { sameAddress } from "../sessionShape";
import Icon from "../components/Icon";
import PageHeader from "../components/PageHeader";
import StatCard from "../components/StatCard";
import StatusBadge from "../components/StatusBadge";
import EmptyState from "../components/EmptyState";
import Skeleton from "../components/Skeleton";
import { TileGrid, TileLink } from "../components/Tile";
import Badge from "../components/Badge";
import { cached, invalidate } from "../chainCache";
import { buildCreatorRosterStats, scoreTone } from "../history";
import { listTestSessions, sessionRoleFor, shortenHex, statusLabel } from "../chain";
import { fetchAllTestListings, type TestListing } from "../testListingApi";
import type { SessionRosterStats } from "../rollNumber";
import type { TestSessionAccount } from "../hooks";
import type { ScorePoint } from "../components/ScoreHistoryChart";

const ScoreHistoryChart = lazy(() => import("../components/ScoreHistoryChart"));

function shorten(hex: string): string {
  return shortenHex(hex, 6, 6);
}

type Row = { sessionId: string; account: TestSessionAccount; stats: SessionRosterStats | null };

export default function CreatorHome() {
  const { address, connecting } = useWallet();

  const [listings, setListings] = useState<TestListing[] | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    // Free (Postgres, no chain RPC) and independent of the wallet resolving --
    // titles for published tests can paint before anything chain-related does.
    // Local development has no /api backend (localDev.ts): nothing to ask.
    if (isLocalDev) return;
    fetchAllTestListings()
      .then(setListings)
      .catch(() => {
        // Best-effort: rows still render, just with TestSession.name or a
        // shortened session id instead of a listing title.
      });
  }, [refreshTick]);

  useEffect(() => {
    setRows(null);
    if (!address) return;
    let cancelled = false;

    cached("sessions", 60_000, listTestSessions)
      .then(async (all) => {
        if (cancelled) return;
        // Created by this wallet, or configured as one of its signers --
        // see sessionRoleFor. Both lists have to agree with the dashboard's.
        const mine = all.filter((s) => sessionRoleFor(s.account, address) !== null);
        // Paint immediately with what's already known (name, status, start
        // time) -- stats fill in a moment later without blocking this.
        setRows(mine.map((s) => ({ sessionId: s.sessionId, account: s.account, stats: null })));

        const statsBySession = await buildCreatorRosterStats(mine);
        if (cancelled) return;
        setRows(
          mine.map((s) => ({ sessionId: s.sessionId, account: s.account, stats: statsBySession.get(s.sessionId) ?? null }))
        );
      })
      .catch(() => {
        if (!cancelled) setRows([]);
      });

    return () => {
      cancelled = true;
    };
  }, [address, refreshTick]);

  const handleRefresh = useCallback(() => {
    invalidate("sessions");
    setRefreshTick((t) => t + 1);
  }, []);

  const listingByPda = useMemo(() => {
    const map = new Map<string, TestListing>();
    // The API returns session ids lowercase; keyed lowercase regardless.
    for (const l of listings ?? []) map.set(l.testPda.toLowerCase(), l);
    return map;
  }, [listings]);

  const titleFor = useCallback(
    (row: Row) => listingByPda.get(row.sessionId)?.title || row.account.name || shorten(row.sessionId),
    [listingByPda]
  );

  const totals = useMemo(() => {
    if (!rows) return null;
    let registered = 0;
    let certificatesIssued = 0;
    const pcts: number[] = [];
    let loaded = 0;
    for (const r of rows) {
      if (!r.stats) continue;
      loaded++;
      registered += r.stats.registered;
      certificatesIssued += r.stats.certificatesIssued;
      if (r.stats.averagePct !== null) pcts.push(r.stats.averagePct);
    }
    return {
      // Only the ones this wallet actually created -- the list now also
      // carries tests it is merely a signer on, which it did not create.
      testsCount: address ? rows.filter((r) => sameAddress(r.account.authority, address)).length : rows.length,
      registered,
      certificatesIssued,
      averagePct: pcts.length > 0 ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null,
      loaded: loaded === rows.length,
    };
  }, [rows, address]);

  const chartPoints: ScorePoint[] = useMemo(() => {
    if (!rows) return [];
    const withScores = rows
      .filter((r) => r.stats && r.stats.averagePct !== null)
      .sort((a, b) => a.account.startTime - b.account.startTime);
    return withScores.slice(-12).map((r) => {
      const pct = r.stats!.averagePct as number;
      return { label: titleFor(r), pct: pct * 100, detail: `avg of ${r.stats!.scored} scored`, tone: scoreTone(pct) };
    });
  }, [rows, titleFor]);

  if (connecting && !address) {
    return (
      <section className="card">
        <PageHeader title="Your exam history" />
        <Skeleton height={120} />
      </section>
    );
  }

  if (!address) {
    return (
      <section className="card">
        <PageHeader title="Your exam history" description="Connect your wallet to see every test you've created." />
        <div className="row wrap" style={{ marginTop: 12 }}>
          <WalletConnectButton />
        </div>
        <TileGrid>
          <TileLink to="/create" icon="plus" title="Create a test" description="Set up a new exam." />
          <TileLink to="/guide?role=creator" icon="route" title="Guide" description="How the creator flow works." />
        </TileGrid>
      </section>
    );
  }

  return (
    <>
      <section className="card">
        <PageHeader
          title="Your exam history"
          description={
            <>
              Everything <code className="mono">{shorten(address)}</code> has run on DecExam.
            </>
          }
          actions={
            // Icon + label, matching every other action in the app (Share
            // results, Print, CSV, Export). As a bare word in the corner
            // this was the only unlabelled-by-icon control on the page,
            // which is what made it disappear. Kept as text rather than
            // icon-only so its purpose survives without a hover.
            <button type="button" className="icon-button" onClick={handleRefresh}>
              <Icon name="refresh" size={15} />
              Refresh
            </button>
          }
        />

        <div className="stat-card-row">
          <StatCard icon="grid" value={totals?.testsCount ?? "..."} label="Tests created" />
          <StatCard
            icon="users"
            tone="success"
            value={totals && totals.loaded ? totals.registered : "..."}
            label="Students registered"
          />
          <StatCard
            icon="award"
            tone="accent"
            value={totals && totals.loaded ? totals.certificatesIssued : "..."}
            label="Certificates issued"
          />
          <StatCard
            icon="bar"
            tone={totals?.averagePct !== null && totals?.averagePct !== undefined ? scoreTone(totals.averagePct) : "neutral"}
            value={
              totals && totals.loaded ? (totals.averagePct !== null ? `${Math.round(totals.averagePct * 100)}%` : "--") : "..."
            }
            label="Average score"
          />
        </div>
      </section>

      <section className="card">
        <PageHeader title="Average score by test" />
        {chartPoints.length === 0 ? (
          <EmptyState icon="bar" title="No scores yet" description="Scores appear here once a test is finalized." />
        ) : (
          <Suspense fallback={<Skeleton height={260} />}>
            <ScoreHistoryChart points={chartPoints} />
          </Suspense>
        )}
        {chartPoints.length === 1 && (
          <p className="hint" style={{ marginTop: 8 }}>
            One test so far -- this fills in as you finalize more.
          </p>
        )}
      </section>

      <section className="card">
        <PageHeader title="Test history" />
        {rows === null && <Skeleton height={160} />}
        {rows && rows.length === 0 && (
          <EmptyState icon="grid" title="No tests yet" description="Create your first test to see it here." />
        )}
        {rows && rows.length > 0 && (
          <div className="table-scroll table-cards">
            <table>
              <thead>
                <tr>
                  <th>Test</th>
                  <th>Status</th>
                  <th>Registered</th>
                  <th>Submitted</th>
                  <th>Certified</th>
                  <th>Avg score</th>
                  <th>Open</th>
                </tr>
              </thead>
              <tbody>
                {rows
                  .slice()
                  .sort((a, b) => b.account.startTime - a.account.startTime)
                  .map((r) => {
                    const status = statusLabel(r.account.status);
                    const pct = r.stats?.averagePct ?? null;
                    return (
                      <tr key={r.sessionId}>
                        {/* Same as the dashboard's test list -- the name
                            is a link to the test, so both tables behave
                            the same way when you click a name. */}
                        <td data-label="Test">
                          <Link
                            className="row-title-link"
                            to={`/session/${r.sessionId}`}
                            aria-label={`Open ${titleFor(r)}`}
                          >
                            {titleFor(r)}
                          </Link>
                        </td>
                        <td data-label="Status">
                          <StatusBadge status={status} />
                        </td>
                        <td data-label="Registered">{r.stats ? r.stats.registered : "..."}</td>
                        <td data-label="Submitted">{r.stats ? r.stats.submitted : "..."}</td>
                        <td data-label="Certified">{r.stats ? r.stats.certificatesIssued : "..."}</td>
                        <td data-label="Avg score">
                          {r.stats === null ? "..." : pct !== null ? <Badge tone={scoreTone(pct)}>{Math.round(pct * 100)}%</Badge> : "--"}
                        </td>
                        <td data-label="Open">
                          {/* `.table-action`, not `.icon-button`: the
                              latter is layout only and left this rendering
                              as bare lowercase link text, outweighed by
                              the status badge two cells away. */}
                          <Link className="table-action" to={`/session/${r.sessionId}`}>
                            Open
                            <Icon name="arrowRight" size={14} />
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <PageHeader title="Quick actions" />
        <TileGrid>
          <TileLink to="/create" icon="plus" title="Create a test" description="Set up a new exam." />
          <TileLink to="/dashboard/creator" icon="grid" title="Manage your tests" description="Register students, unlock, finalize." />
          <TileLink to="/guide?role=creator" icon="route" title="Guide" description="How the creator flow works." />
        </TileGrid>
      </section>
    </>
  );
}
