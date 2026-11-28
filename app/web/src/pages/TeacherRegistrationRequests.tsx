import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { useEnsureTeacherSession } from "../teacherAuth";
import { parseSessionId } from "../chain";
import { isLocalDev } from "../localDev";
import { useUnsavedWork } from "../useAutoRefresh";
import { COUNTRIES } from "../countries";
import Skeleton from "../components/Skeleton";
import EmptyState from "../components/EmptyState";
import PageHeader from "../components/PageHeader";
import StatusBadge from "../components/StatusBadge";
import CandidateDrawer from "../components/CandidateDrawer";
import BatchRegisterModal from "../components/BatchRegisterModal";
import {
  fetchTeacherRequests,
  fetchTestListing,
  rejectJoinRequest,
  type TeacherRequestRow,
  type TeacherRequestsPage,
  type TestListing,
} from "../testListingApi";

// Mirrors api/requests/prepare-register.ts and batch-register.ts's own
// MAX_BATCH -- see the comment there for why 100 is safe. Selection
// already persists across pages (the `selected` Map below), so a teacher
// can page through this list (20/page) building up to 100 selected before
// approving them all in one batch.
const MAX_BATCH = 100;

export default function TeacherRegistrationRequests() {
  // The route parameter kept its name; it holds a session id (`0x` + 64
  // hex) now. Normalized to the lowercase form the API stores and returns.
  const { pda: pdaParam } = useParams<{ pda: string }>();
  const pda = useMemo(() => parseSessionId(pdaParam), [pdaParam]);
  const ensureTeacherSession = useEnsureTeacherSession();
  const [listing, setListing] = useState<TestListing | null>(null);
  const [data, setData] = useState<TeacherRequestsPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [country, setCountry] = useState("");
  const [sort, setSort] = useState("newest");
  const [page, setPage] = useState(1);
  // Keyed by request id, not just a Set of ids -- a selection made on one
  // page must survive navigating to another page (whose `data.items` no
  // longer includes that row), so the full row is cached here rather than
  // re-derived from whatever page happens to be loaded when the batch
  // modal opens.
  const [selected, setSelected] = useState<Map<string, TeacherRequestRow>>(new Map());
  const [showModal, setShowModal] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [openCandidate, setOpenCandidate] = useState<TeacherRequestRow | null>(null);

  // A teacher ticking their way through a long list of requests before
  // hitting "approve selected" has real, unsaved work: the periodic
  // reload would silently empty the selection and they would only find
  // out when the bulk-action bar vanished mid-review. Filters and paging
  // deliberately don't count -- those are cheap to redo, and suppressing
  // the refresh for them would leave the queue stale exactly while
  // someone is working through it.
  useUnsavedWork(selected.size > 0);

  const refresh = useCallback(async () => {
    if (!pda) return;
    // Local development has no /api backend (localDev.ts) and so no
    // student accounts to have requested anything: an empty queue, not an
    // error. Students are registered directly on the Register page there.
    if (isLocalDev) {
      setListing(null);
      setData({ items: [], total: 0, page: 1, pageSize: 20 });
      setLoading(false);
      return;
    }
    setLoading(true);
    setAuthError(null);
    try {
      await ensureTeacherSession();
      const [listingRow, page1] = await Promise.all([
        fetchTestListing(pda).catch(() => null),
        fetchTeacherRequests(pda, { q, status, country, sort, page }),
      ]);
      setListing(listingRow);
      setData(page1);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "failed to load requests");
    } finally {
      setLoading(false);
    }
    // ensureTeacherSession is intentionally included -- its identity changes
    // whenever the connected wallet's address/signMessage change (see
    // teacherAuth.ts), which is exactly what needs to re-trigger this: the
    // wallet's silent restore resolves a moment after this page's
    // first render, and without ensureTeacherSession as a dependency here,
    // this closure would freeze on whatever address existed at that first
    // render (often null) and never see the wallet connect at all.
  }, [pda, q, status, country, sort, page, refreshTick, ensureTeacherSession]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const pendingOnPage = useMemo(() => (data?.items ?? []).filter((r) => r.status === "pending"), [data]);

  const toggleSelect = (row: TeacherRequestRow) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(row.id)) {
        next.delete(row.id);
      } else {
        if (next.size >= MAX_BATCH) return prev;
        next.set(row.id, row);
      }
      return next;
    });
  };

  const selectAllOnPage = () => {
    setSelected((prev) => {
      const next = new Map(prev);
      for (const row of pendingOnPage) {
        if (next.size >= MAX_BATCH) break;
        next.set(row.id, row);
      }
      return next;
    });
  };

  const handleReject = async (id: string) => {
    const reason = window.prompt("Reason for rejecting (optional):") ?? undefined;
    await rejectJoinRequest(id, reason);
    setRefreshTick((t) => t + 1);
  };

  if (!pda) {
    return (
      <section className="card">
        <PageHeader title="Registration requests" />
        <p className="hint error">that's not a valid test id</p>
      </section>
    );
  }

  const selectedRows = Array.from(selected.values());

  return (
    <>
      <section className="card">
        <PageHeader
          title={`Registration requests${listing ? ` -- ${listing.title}` : ""}`}
          description={`Students who requested to join this test through their student account. Approving registers them on-chain immediately, up to ${MAX_BATCH} at a time.`}
        />

        {authError && <p className="hint error">{authError}</p>}

        <div className="data-table-toolbar">
          <input
            type="search"
            placeholder="Search by name or ID"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
          <select
            aria-label="Filter by status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All statuses</option>
            <option value="pending">Pending</option>
            <option value="approved">Registered</option>
            <option value="rejected">Rejected</option>
            <option value="registration_closed">Registration closed</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <select
            aria-label="Filter by country"
            value={country}
            onChange={(e) => {
              setCountry(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All countries</option>
            {COUNTRIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <select aria-label="Sort order" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="name">Name (A-Z)</option>
          </select>
          <span className="data-table-count">{data ? `${data.total} request(s)` : ""}</span>
        </div>

        {loading && <Skeleton height={200} />}

        {!loading && data && data.items.length === 0 && (
          <EmptyState icon="users" title="No requests match" description="Try a different search or filter." />
        )}

        {!loading && data && data.items.length > 0 && (
          <>
            <div className="row wrap" style={{ marginBottom: 10, alignItems: "center" }}>
              <button type="button" onClick={selectAllOnPage} disabled={pendingOnPage.length === 0}>
                Select all pending on this page
              </button>
            </div>

            {/* table-cards: below 640px each row renders as a stacked
                card instead of a squeezed eleven-column scroller. The
                secondary columns are dropped there (see .col-secondary in
                App.css) -- tapping the row still opens the drawer with
                the complete record. */}
            <div className="table-scroll table-cards">
              <table>
                <thead>
                  <tr>
                    <th></th>
                    <th>Candidate</th>
                    <th>Guardian</th>
                    <th>ID</th>
                    <th>Country</th>
                    <th>Email</th>
                    <th>Mobile</th>
                    <th>Institution</th>
                    <th>Requested</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((row) => (
                    <tr key={row.id} className="table-row-clickable" onClick={() => setOpenCandidate(row)}>
                      <td onClick={(e) => e.stopPropagation()}>
                        {/* The label is the tap target -- a bare 20px
                            checkbox sits inside a row that opens a drawer
                            on tap, so a near miss opens the drawer instead
                            of selecting the candidate. See .tap-target. */}
                        <label className="tap-target" aria-label={`Select ${row.fullName}`}>
                          <input
                            type="checkbox"
                            checked={selected.has(row.id)}
                            disabled={row.status !== "pending"}
                            onChange={() => toggleSelect(row)}
                          />
                        </label>
                      </td>
                      <td data-label="Candidate">{row.fullName}</td>
                      <td className="hint col-secondary" data-label="Guardian">{row.guardianName}</td>
                      <td className="mono cell-nowrap" data-label="ID">{row.idNumberMasked}</td>
                      <td className="hint col-secondary" data-label="Country">{row.countryResidence}</td>
                      <td className="hint col-secondary" data-label="Email">{row.email}</td>
                      <td className="hint col-secondary" data-label="Mobile">{row.mobile}</td>
                      <td className="hint col-secondary" data-label="Institution">{row.institution}</td>
                      <td className="hint" data-label="Requested">{new Date(row.requestedAt).toLocaleDateString()}</td>
                      <td data-label="Status">
                        <StatusBadge status={row.status} />
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        {row.status === "pending" && (
                          <button type="button" onClick={() => handleReject(row.id)}>
                            Reject
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="data-table-pagination">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </button>
              <span className="hint">
                Page {page} of {totalPages}
              </span>
              <button type="button" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                Next
              </button>
            </div>
          </>
        )}
      </section>

      {selected.size > 0 && (
        <div className="bulk-action-bar">
          <span className={`selection-counter${selected.size >= MAX_BATCH ? " at-limit" : ""}`}>
            {selected.size} candidate{selected.size === 1 ? "" : "s"} selected
          </span>
          {selected.size >= MAX_BATCH && <span className="hint error">Maximum {MAX_BATCH} per batch reached.</span>}
          <div className="bulk-action-bar-actions">
            <button type="button" onClick={() => setSelected(new Map())}>
              Clear selection
            </button>
            <button type="button" onClick={() => setShowModal(true)}>
              Register selected students
            </button>
          </div>
        </div>
      )}

      <BatchRegisterModal
        open={showModal}
        onClose={() => setShowModal(false)}
        testPda={pda}
        items={selectedRows}
        onRemove={(id) =>
          setSelected((prev) => {
            const next = new Map(prev);
            next.delete(id);
            return next;
          })
        }
        onDone={() => {
          setSelected(new Map());
          setRefreshTick((t) => t + 1);
        }}
      />

      <CandidateDrawer row={openCandidate} testPda={pda} onClose={() => setOpenCandidate(null)} />
    </>
  );
}
