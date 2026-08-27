import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useStudentAuth } from "../studentAuth";
import { KeyValueList, KeyValueRow } from "../components/KeyValue";
import { ID_TYPE_LABEL } from "../idFormat";
import { maskId } from "../idMask";
import EmptyState from "../components/EmptyState";
import Skeleton from "../components/Skeleton";
import Badge from "../components/Badge";
import { listTestSessions, statusLabel } from "../solana";
import {
  cancelJoinRequest,
  fetchAllTestListings,
  fetchMyRequests,
  fetchNotifications,
  markNotificationRead,
  type MyRequest,
  type StudentNotification,
  type TestListing,
} from "../testListingApi";

type OpenTest = { pda: string; listing: TestListing; onChainStatus: string; startTime: number };

const REQUEST_BADGE_TONE: Record<MyRequest["status"], "neutral" | "success" | "danger" | "warning"> = {
  pending: "warning",
  approved: "success",
  rejected: "danger",
  registration_closed: "neutral",
  cancelled: "neutral",
};

const REQUEST_LABEL: Record<MyRequest["status"], string> = {
  pending: "Pending",
  approved: "Registered",
  rejected: "Rejected",
  registration_closed: "Registration closed",
  cancelled: "Cancelled",
};

export default function StudentDashboard() {
  const navigate = useNavigate();
  const { student, loading, logout } = useStudentAuth();
  const [openTests, setOpenTests] = useState<OpenTest[] | null>(null);
  const [myRequests, setMyRequests] = useState<MyRequest[] | null>(null);
  const [notifications, setNotifications] = useState<StudentNotification[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const refresh = useCallback(() => {
    listTestSessions()
      .then(async (sessions) => {
        const listings = await fetchAllTestListings();
        const byPda = new Map(listings.map((l) => [l.testPda, l]));
        const merged: OpenTest[] = [];
        for (const s of sessions) {
          const pda = s.pubkey.toBase58();
          const listing = byPda.get(pda);
          if (!listing) continue; // no self-service listing published for this test
          merged.push({ pda, listing, onChainStatus: statusLabel(s.account.status), startTime: s.account.startTime.toNumber() });
        }
        setOpenTests(merged);
      })
      .catch(() => setOpenTests([]));
    fetchMyRequests()
      .then(setMyRequests)
      .catch(() => setMyRequests([]));
    fetchNotifications()
      .then(setNotifications)
      .catch(() => setNotifications([]));
  }, []);

  useEffect(() => {
    if (!loading && !student) navigate("/student/login");
  }, [loading, student, navigate]);

  useEffect(() => {
    if (student) refresh();
  }, [student, refresh]);

  if (loading) {
    return (
      <section className="card">
        <Skeleton height={24} width={220} />
      </section>
    );
  }
  if (!student) return null;

  const requestedPdas = new Set((myRequests ?? []).map((r) => r.testPda));
  const query = search.trim().toLowerCase();
  const visibleOpenTests = (openTests ?? []).filter(
    ({ listing }) =>
      !query ||
      listing.title.toLowerCase().includes(query) ||
      (listing.creatorOrgName ?? "").toLowerCase().includes(query)
  );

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
        <div className="test-card-title-row">
          <h2>Welcome, {student.fullName}</h2>
          <button
            className="landing-btn-outline landing-btn-sm"
            onClick={async () => {
              await logout();
              navigate("/student/login");
            }}
          >
            Log out
          </button>
        </div>
        <KeyValueList>
          <KeyValueRow label="Email">{student.email}</KeyValueRow>
          <KeyValueRow label={ID_TYPE_LABEL[student.idType]}>{maskId(student.idNumber, student.idType)}</KeyValueRow>
          <KeyValueRow label="Institution">{student.institution}</KeyValueRow>
        </KeyValueList>
      </section>

      {notifications !== null && notifications.length > 0 && (
        <section className="card">
          <h2>Notifications</h2>
          <ul className="notification-list">
            {notifications.map((n) => (
              <li key={n.id} className={n.readAt ? "notification-read" : "notification-unread"}>
                <span>{n.message}</span>
                <span className="hint">{new Date(n.createdAt).toLocaleString()}</span>
                {!n.readAt && (
                  <button
                    type="button"
                    onClick={async () => {
                      await markNotificationRead(n.id);
                      setNotifications((prev) => prev && prev.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)));
                    }}
                  >
                    Mark read
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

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
            {visibleOpenTests.map(({ pda, listing, onChainStatus, startTime }) => {
              const alreadyRequested = requestedPdas.has(pda);
              // Registration has no separate open/close window -- it's
              // simply open until the exam's own scheduled start time (see
              // api/tests/[pda]/requests.ts, which enforces the same rule
              // server-side).
              const closed = onChainStatus !== "created" || Date.now() >= startTime * 1000;
              return (
                <div className="test-card" key={pda}>
                  <div className="test-card-title-row">
                    <strong>{listing.title}</strong>
                  </div>
                  <div className="test-card-meta">
                    {listing.creatorOrgName && <span>{listing.creatorOrgName}</span>}
                    {listing.capacitySeats !== null && <span>{listing.capacitySeats} seat(s)</span>}
                    <span>Registration closes when the exam starts: {new Date(startTime * 1000).toLocaleString()}</span>
                  </div>
                  {listing.description && <p className="test-card-desc">{listing.description}</p>}
                  {listing.eligibility && <p className="test-card-desc">Eligibility: {listing.eligibility}</p>}
                  {alreadyRequested ? (
                    <Badge tone="neutral">Already requested</Badge>
                  ) : (
                    <button type="button" disabled={!!closed} onClick={() => navigate(`/student/tests/${pda}/join`)}>
                      {closed ? "Registration closed" : "Request to join"}
                    </button>
                  )}
                </div>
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
          <div className="table-scroll">
            <table>
              <tbody>
                {myRequests.map((r) => (
                  <tr key={r.id}>
                    <td>{r.title ?? r.testPda}</td>
                    <td>
                      <Badge tone={REQUEST_BADGE_TONE[r.status]}>{REQUEST_LABEL[r.status]}</Badge>
                    </td>
                    <td className="hint">{new Date(r.requestedAt).toLocaleString()}</td>
                    <td>
                      {r.status === "approved" && r.rollNumber !== null && (
                        <span className="row" style={{ gap: 10 }}>
                          <Link to={`/session/${r.testPda}/take?roll=${r.rollNumber}`}>take test</Link>
                          <Link to={`/session/${r.testPda}/results?roll=${r.rollNumber}`}>results</Link>
                        </span>
                      )}
                    </td>
                    <td>
                      {r.status === "pending" && r.allowCancellation !== "false" && (
                        <button type="button" disabled={busyId === r.id} onClick={() => handleCancel(r.id)}>
                          Cancel
                        </button>
                      )}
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
