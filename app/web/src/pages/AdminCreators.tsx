import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import CreatorStatusBadge from "../components/CreatorStatusBadge";
import EmptyState from "../components/EmptyState";
import Skeleton from "../components/Skeleton";
import ConfirmModal from "../components/ConfirmModal";
import { useLog } from "../log";
import { describeError } from "../errors";
import { approveCreator, fetchCreatorRequests, rejectCreator, removeCreator, setCreatorTier, type CreatorFilters, type CreatorRequest } from "../adminApi";
import type { CreatorStatus } from "../creatorApi";
import type { Tier } from "../pricingRules";

type PendingAction = { request: CreatorRequest; kind: "approve" | "reject" | "remove" };

/**
 * The Admin dashboard's test-creator approval queue: every wallet that
 * has registered, its current status, and approve/reject/remove actions.
 * Server-side authorization (api/auth/[action].ts's handleCreatorDecision)
 * is what actually enforces who can call this -- RequireAdmin (App.tsx)
 * is only the UI convenience that keeps a non-admin from landing here.
 *
 * A row with no `fullName` is a wallet grandfathered in as `approved`
 * when this table was introduced (it was already creating tests before
 * approval existed) -- shown as "Grandfathered" rather than a blank name,
 * so it reads as intentional rather than missing data.
 */
export default function AdminCreators() {
  const { log } = useLog();
  const [requests, setRequests] = useState<CreatorRequest[] | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<CreatorFilters["status"]>("");
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tierBusyId, setTierBusyId] = useState<string | null>(null);

  const refresh = useCallback(() => {
    fetchCreatorRequests({ q: q.trim() || undefined, status: status || undefined })
      .then(setRequests)
      .catch((err) => {
        setError(describeError(err));
        setRequests([]);
      });
  }, [q, status]);

  useEffect(() => {
    const timer = window.setTimeout(refresh, 300);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  const confirmAction = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      const name = pending.request.fullName || "This wallet";
      if (pending.kind === "approve") {
        await approveCreator(pending.request.id);
        log(`${name} can now create tests`);
      } else if (pending.kind === "reject") {
        await rejectCreator(pending.request.id);
        log(`${name}'s creator request was rejected`);
      } else {
        await removeCreator(pending.request.id);
        log(`${name}'s creator access was removed`);
      }
      setPending(null);
      refresh();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleTierChange = async (request: CreatorRequest, tier: Tier) => {
    setTierBusyId(request.id);
    try {
      await setCreatorTier(request.id, tier);
      log(`${request.fullName || "This wallet"} is now on the ${tier === "free" ? "Free" : "Extended"} plan`);
      refresh();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setTierBusyId(null);
    }
  };

  return (
    <>
      <section className="card">
        <PageHeader
          title="Manage test creators"
          description="Every wallet that has registered as a test creator. Approving lets that wallet create new tests; removing an approved creator only blocks new tests -- it never affects tests they've already created."
        />

        <div className="data-table-toolbar">
          <input
            type="search"
            placeholder="Search by name, email, wallet, or institution"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {/* The visible cue is the "All statuses" option itself, which a
              screen reader only reaches after the control is announced --
              by which point it has no name. */}
          <select
            aria-label="Filter by status"
            value={status}
            onChange={(e) => setStatus(e.target.value as CreatorStatus | "")}
          >
            <option value="">All statuses</option>
            <option value="pending">Pending review</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="removed">Removed</option>
          </select>
          {requests && <span className="data-table-count">{requests.length} request(s)</span>}
        </div>

        {error && <p className="hint error">{error}</p>}
        {requests === null && <Skeleton height={200} />}
        {requests !== null && requests.length === 0 && (
          <EmptyState icon="users" title="No creator requests found" description="Try a different search or status filter." />
        )}
        {requests !== null && requests.length > 0 && (
          <div className="table-scroll table-cards">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Wallet</th>
                  <th>Email</th>
                  <th>Institution</th>
                  <th>Status</th>
                  <th>Tier</th>
                  <th className="no-print">
                    <span className="sr-only-th">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {requests.map((request) => (
                  <tr key={request.id}>
                    <td data-label="Name">{request.fullName || <span className="hint">Grandfathered</span>}</td>
                    <td data-label="Wallet" className="mono">
                      {request.wallet.slice(0, 6)}...{request.wallet.slice(-6)}
                    </td>
                    <td data-label="Email" className="mono">
                      {request.email || "--"}
                    </td>
                    <td data-label="Institution">{request.institution || "--"}</td>
                    <td data-label="Status">
                      <CreatorStatusBadge status={request.status} />
                      {request.rejectionReason && <p className="hint">{request.rejectionReason}</p>}
                    </td>
                    {/* The tier select is named per row, not just "Tier":
                        the column header labels the column, but a screen
                        reader moving control to control hears each select
                        on its own, and four identically-named ones give no
                        way to tell whose tier is whose. */}
                    <td data-label="Tier">
                      {request.status === "approved" ? (
                        <select
                          aria-label={`Tier for ${request.fullName || request.wallet}`}
                          value={request.tier}
                          disabled={tierBusyId === request.id}
                          onChange={(e) => handleTierChange(request, e.target.value as Tier)}
                        >
                          <option value="free">Free</option>
                          <option value="extended">Extended</option>
                        </select>
                      ) : (
                        <span className="hint">--</span>
                      )}
                    </td>
                    <td className="no-print">
                      <div className="row wrap">
                        {/* Available in every status: what a creator has
                            built is worth seeing whether or not they are
                            currently approved, and it is where delete and
                            unlist live. */}
                        <Link to={`/admin/creators/${request.id}`}>View</Link>
                      </div>
                      {request.status === "pending" && (
                        <div className="row wrap">
                          <button type="button" onClick={() => setPending({ request, kind: "approve" })}>
                            Approve
                          </button>
                          <button type="button" className="btn-danger-ghost" onClick={() => setPending({ request, kind: "reject" })}>
                            Reject
                          </button>
                        </div>
                      )}
                      {request.status === "approved" && (
                        <button type="button" className="btn-danger-ghost" onClick={() => setPending({ request, kind: "remove" })}>
                          Remove
                        </button>
                      )}
                      {(request.status === "rejected" || request.status === "removed") && (
                        <button type="button" onClick={() => setPending({ request, kind: "approve" })}>
                          Approve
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

      <ConfirmModal
        open={!!pending}
        onClose={() => setPending(null)}
        onConfirm={confirmAction}
        busy={busy}
        tone={pending?.kind === "reject" || pending?.kind === "remove" ? "danger" : "default"}
        title={
          pending?.kind === "approve" ? "Approve this creator?" : pending?.kind === "reject" ? "Reject this request?" : "Remove this creator?"
        }
        confirmLabel={pending?.kind === "approve" ? "Approve" : pending?.kind === "reject" ? "Reject" : "Remove"}
        message={
          pending?.kind === "approve" ? (
            <>
              <strong>{pending.request.fullName || "This wallet"}</strong> will be able to create new tests and publish
              them for student self-registration.
            </>
          ) : pending?.kind === "reject" ? (
            <>
              <strong>{pending?.request.fullName || "This wallet"}</strong>'s request will be rejected. They can
              register again later.
            </>
          ) : (
            <>
              <strong>{pending?.request.fullName || "This wallet"}</strong> will no longer be able to create new
              tests. Tests they've already created, and their dashboards, are not affected.
            </>
          )
        }
      />
    </>
  );
}
