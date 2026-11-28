import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useStudentAuth } from "../studentAuth";
import { usePoll } from "../usePoll";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { ID_TYPE_LABEL } from "../idFormat";
import { maskId } from "../idMask";
import EmptyState from "../components/EmptyState";
import Icon from "../components/Icon";
import Skeleton from "../components/Skeleton";
import Badge from "../components/Badge";
import RoleBadge from "../components/RoleBadge";
import StatusBadge from "../components/StatusBadge";
import StatCard from "../components/StatCard";
import PageHeader from "../components/PageHeader";
import TestCard from "../components/TestCard";
import { listTestSessions, statusLabel, type SessionEntry } from "../chain";
import MyExamCode, { TakeLinkWithCode } from "../components/MyExamCode";
import { cached } from "../chainCache";
import {
  cancelJoinRequest,
  fetchAllTestListings,
  fetchMyRequests,
  type MyRequest,
  type TestListing,
} from "../testListingApi";

type OpenTest = { pda: string; listing: TestListing; onChainStatus: string; startTime: number };

export default function StudentDashboard() {
  const navigate = useNavigate();
  const { student, loading, logout } = useStudentAuth();
  const [openTests, setOpenTests] = useState<OpenTest[] | null>(null);
  const [myRequests, setMyRequests] = useState<MyRequest[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  // Split deliberately from refreshOpenTests below. This one is a single
  // Postgres read behind a Vercel Function -- no chain RPC at all -- which
  // is what makes it safe to poll. It is also
  // the only thing on this page that changes without the student doing
  // anything: a teacher approving their request flips Pending -> Registered
  // server-side, and before this the student only saw that when the whole
  // page happened to reload.
  const refreshMyRequests = useCallback(() => {
    fetchMyRequests()
      .then(setMyRequests)
      .catch(() => setMyRequests([]));
  }, []);

  // The open-tests list, by contrast, calls listTestSessions() -- a paged
  // read of every open test on the contract, the heaviest read the app
  // makes. Fetched once on mount, never on a timer: new tests appear on the order
  // of days, not seconds.
  const refreshOpenTests = useCallback(() => {
    cached<SessionEntry[]>("sessions", 60_000, listTestSessions)
      .then(async (sessions) => {
        const listings = await fetchAllTestListings();
        // Session ids are compared in lowercase: the chain layer returns
        // them that way, and so does the API, but nothing here should
        // depend on both staying true.
        const byPda = new Map(listings.map((l) => [l.testPda.toLowerCase(), l]));
        const merged: OpenTest[] = [];
        for (const s of sessions) {
          const pda = s.sessionId;
          const listing = byPda.get(pda);
          if (!listing) continue; // no self-service listing published for this test
          merged.push({ pda, listing, onChainStatus: statusLabel(s.account.status), startTime: s.account.startTime });
        }
        setOpenTests(merged);
      })
      .catch(() => setOpenTests([]));
  }, []);

  const refresh = useCallback(() => {
    refreshOpenTests();
    refreshMyRequests();
  }, [refreshOpenTests, refreshMyRequests]);

  useEffect(() => {
    if (!loading && !student) navigate("/student/login");
  }, [loading, student, navigate]);

  useEffect(() => {
    if (student) refresh();
  }, [student, refresh]);

  // Polled, plus an immediate re-read whenever the tab regains focus, so a
  // teacher's approval lands without the student reloading anything.
  // 60s rather than the original 15s: at 15s Neon's 5-minute autosuspend
  // could never trigger while any student had a tab open, so the compute
  // billed continuously for a list that changes when a teacher acts.
  usePoll(refreshMyRequests, 60_000, !!student);

  if (loading) {
    return (
      <section className="card">
        <Skeleton height={24} width={220} />
      </section>
    );
  }
  if (!student) return null;

  const requestedPdas = new Set((myRequests ?? []).map((r) => r.testPda.toLowerCase()));
  const query = search.trim().toLowerCase();
  const visibleOpenTests = (openTests ?? []).filter(
    ({ listing }) =>
      !query ||
      listing.title.toLowerCase().includes(query) ||
      (listing.creatorOrgName ?? "").toLowerCase().includes(query)
  );

  const isClosed = (t: OpenTest) => t.onChainStatus !== "created" || Date.now() >= t.startTime * 1000;
  const availableCount = (openTests ?? []).filter((t) => !requestedPdas.has(t.pda) && !isClosed(t)).length;
  const pendingCount = (myRequests ?? []).filter((r) => r.status === "pending").length;
  const registeredCount = (myRequests ?? []).filter((r) => r.status === "approved").length;

  // The dashboard's "what's next" highlight: the registered test the student
  // should be looking at right now.
  //
  // Includes tests that have already started, not only future ones. The
  // filter used to be `startTime > now`, which meant the card vanished at
  // the exact moment the exam opened -- precisely when the student needs
  // the shortcut into it -- leaving them to scroll down and hunt for the
  // "take test" link in the requests table.
  //
  // A live exam sorts ahead of anything merely scheduled; among the rest,
  // soonest first.
  const upcoming = (myRequests ?? [])
    .filter((r) => r.status === "approved")
    .map((r) => ({ request: r, test: (openTests ?? []).find((t) => t.pda === r.testPda.toLowerCase()) }))
    .filter(
      (u): u is { request: MyRequest; test: OpenTest } =>
        !!u.test && (u.test.onChainStatus === "unlocked" || u.test.startTime * 1000 > Date.now())
    )
    .sort((a, b) => {
      const liveA = a.test.onChainStatus === "unlocked" ? 0 : 1;
      const liveB = b.test.onChainStatus === "unlocked" ? 0 : 1;
      return liveA - liveB || a.test.startTime - b.test.startTime;
    })[0];

  const handleCancel = async (id: string) => {
    setBusyId(id);
    try {
      await cancelJoinRequest(id);
      refresh();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <section className="card">
        <PageHeader
          title={`Welcome back, ${student.fullName.split(" ")[0]}`}
          description="Here's your test activity and the tests currently open for registration."
          actions={
            <button
              className="landing-btn-outline landing-btn-sm"
              onClick={async () => {
                await logout();
                navigate("/student/login");
              }}
            >
              Log out
            </button>
          }
        />
        <KeyValueList>
          <KeyValueRow label="Email">{student.email}</KeyValueRow>
          <KeyValueRow label={ID_TYPE_LABEL[student.idType]}>{maskId(student.idNumber, student.idType)}</KeyValueRow>
          <KeyValueRow label="Institution">{student.institution}</KeyValueRow>
          {student.role !== "candidate" && (
            <KeyValueRow label="Role">
              <RoleBadge role={student.role} />{" "}
              <Link to={student.role === "admin" ? "/admin" : "/editor"}>
                {student.role === "admin" ? "Go to admin dashboard" : "Go to my posts"}
              </Link>
            </KeyValueRow>
          )}
        </KeyValueList>
      </section>

      <div className="stat-card-row">
        <StatCard icon="clock" tone="accent" value={openTests === null ? "..." : availableCount} label="Available tests" />
        <StatCard icon="activity" tone="warning" value={myRequests === null ? "..." : pendingCount} label="Pending requests" />
        <StatCard icon="award" tone="success" value={myRequests === null ? "..." : registeredCount} label="Registered tests" />
      </div>

      {upcoming &&
        (() => {
          // A roll number is what the exam page identifies the student by,
          // so without one there is nowhere to link to -- the card stays
          // static rather than offering a button that goes nowhere.
          const live = upcoming.test.onChainStatus === "unlocked";
          const roll = upcoming.request.rollNumber;


          const body = (
            <>
              <div className="next-test-main">
                <div>
                  <p className="next-test-title">{upcoming.test.listing.title}</p>
                  <p className="hint" style={{ margin: 0 }}>
                    {upcoming.test.listing.creatorOrgName && `${upcoming.test.listing.creatorOrgName} -- `}
                    {live ? "In progress now" : `Starts ${new Date(upcoming.test.startTime * 1000).toLocaleString()}`}
                  </p>
                </div>
                <StatusBadge status={upcoming.request.status} />
              </div>
              {roll !== null && (
                <span className={`next-test-cta${live ? " next-test-cta-live" : ""}`}>
                  {live ? "Take test now" : "Open test"}
                  <Icon name="arrowRight" size={16} />
                </span>
              )}
            </>
          );

          return (
            <section className="card next-test">
              <h2>Your next test</h2>
              {/* A real <Link>, not a click handler on the card: it has to
                  be reachable by keyboard, openable in a new tab, and
                  announced as a link. The whole card is the target so it
                  is hard to miss on a phone. */}
              {roll !== null ? (
                <TakeLinkWithCode testPda={upcoming.request.testPda} rollNumber={roll} className="next-test-link">
                  {body}
                </TakeLinkWithCode>
              ) : (
                <div className="next-test-link next-test-link-static">{body}</div>
              )}
            </section>
          );
        })()}

      <section className="card">
        <h2>Currently open tests</h2>
        {openTests !== null && openTests.length > 0 && (
          <div className="data-table-toolbar">
            <input
              type="search"
              placeholder="Search open tests by name or organization"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <span className="data-table-count">{visibleOpenTests.length} test(s)</span>
          </div>
        )}
        {openTests === null && <Skeleton height={120} />}
        {openTests !== null && openTests.length === 0 && (
          <EmptyState
            icon="clock"
            title="No open tests right now"
            description="Tests a creator has published for self-registration will show up here."
          />
        )}
        {openTests !== null && openTests.length > 0 && visibleOpenTests.length === 0 && (
          <EmptyState
            icon="clock"
            title="No tests match your search"
            description="Try a different name or organization."
          />
        )}
        {visibleOpenTests.length > 0 && (
          <div className="test-card-grid">
            {visibleOpenTests.map((t) => {
              const alreadyRequested = requestedPdas.has(t.pda);
              const closed = isClosed(t);
              return (
                <TestCard
                  key={t.pda}
                  title={t.listing.title}
                  meta={[
                    t.listing.creatorOrgName,
                    t.listing.capacitySeats !== null ? `${t.listing.capacitySeats} seat(s)` : null,
                    `Registration closes when the exam starts: ${new Date(t.startTime * 1000).toLocaleString()}`,
                  ].filter((m): m is string => !!m)}
                  description={t.listing.description ?? undefined}
                  eligibility={t.listing.eligibility ?? undefined}
                  footer={
                    alreadyRequested ? (
                      <Badge tone="neutral">Already requested</Badge>
                    ) : (
                      <button type="button" disabled={closed} onClick={() => navigate(`/student/tests/${t.pda}/join`)}>
                        {closed ? "Registration closed" : "Request to join"}
                      </button>
                    )
                  }
                />
              );
            })}
          </div>
        )}
      </section>

      <section className="card">
        <h2>My requests</h2>
        {myRequests === null && <Skeleton height={80} />}
        {myRequests !== null && myRequests.length === 0 && (
          <EmptyState
            icon="activity"
            title="No requests yet"
            description="Once you request to join a test, its status will show up here."
          />
        )}
        {myRequests !== null && myRequests.length > 0 && (
          <div className="table-scroll table-cards">
            <table>
              <thead>
                <tr>
                  <th>Test</th>
                  <th>Status</th>
                  <th>Requested</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {myRequests.map((r) => (
                  <tr key={r.id}>
                    <td data-label="Test">{r.title ?? r.testPda}</td>
                    <td data-label="Status">
                      <StatusBadge status={r.status} />
                    </td>
                    <td className="hint" data-label="Requested">{new Date(r.requestedAt).toLocaleString()}</td>
                    <td>
                      <span className="row" style={{ gap: 10 }}>
                        {r.status === "approved" && r.rollNumber !== null && (
                          <>
                            <MyExamCode testPda={r.testPda} rollNumber={r.rollNumber} />
                            <Link to={`/session/${r.testPda}/results?roll=${r.rollNumber}`}>results</Link>
                          </>
                        )}
                        {r.status === "pending" && r.allowCancellation !== "false" && (
                          <button type="button" disabled={busyId === r.id} onClick={() => handleCancel(r.id)}>
                            Cancel
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
