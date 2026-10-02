import { useCallback, useEffect, useState } from "react";
import PageHeader from "../components/PageHeader";
import RoleBadge from "../components/RoleBadge";
import EmptyState from "../components/EmptyState";
import Skeleton from "../components/Skeleton";
import ConfirmModal from "../components/ConfirmModal";
import { useLog } from "../log";
import { describeError } from "../errors";
import { deleteUser, demoteToCandidate, fetchAllUsers, promoteToEditor, type ManagedUser, type UserFilters } from "../adminApi";
import type { AccountRole } from "../studentApi";

type PendingAction = { user: ManagedUser; kind: "promote" | "demote" | "delete" };

/**
 * The Admin dashboard's user/role management: every registered account,
 * its current role, and promote-to-editor / revoke-to-candidate actions.
 * Server-side authorization (api/auth/[action].ts's requireAccountRole
 * check) is what actually enforces who can call this -- this page's own
 * RequireAdmin guard (App.tsx) is only the UI convenience that keeps a
 * non-admin from landing here in the first place.
 */
export default function AdminUsers() {
  const { log } = useLog();
  const [users, setUsers] = useState<ManagedUser[] | null>(null);
  const [q, setQ] = useState("");
  const [role, setRole] = useState<UserFilters["role"]>("");
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    fetchAllUsers({ q: q.trim() || undefined, role: role || undefined })
      .then(setUsers)
      .catch((err) => {
        setError(describeError(err));
        setUsers([]);
      });
  }, [q, role]);

  useEffect(() => {
    // Debounced: a search box that re-fetches on every keystroke against
    // the whole account list is the kind of thing that feels fine at 20
    // users and janky at 2,000 -- 300ms is short enough that it still
    // reads as "instant" to whoever's typing.
    const timer = window.setTimeout(refresh, 300);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  const confirmAction = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      if (pending.kind === "promote") {
        await promoteToEditor(pending.user.id);
        log(`${pending.user.fullName} is now an Editor`);
      } else if (pending.kind === "demote") {
        await demoteToCandidate(pending.user.id);
        log(`${pending.user.fullName} is now a Candidate`);
      } else {
        await deleteUser(pending.user.id);
        log(`${pending.user.fullName}'s account was permanently deleted`);
      }
      setPending(null);
      refresh();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="card">
        <PageHeader
          title="Manage users"
          description="Every registered candidate account, and its current role. Promote a candidate to Editor to let them author blog posts, or revoke an Editor back to Candidate."
        />

        <div className="data-table-toolbar">
          <input
            type="search"
            placeholder="Search by name or email"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select aria-label="Filter by role" value={role} onChange={(e) => setRole(e.target.value as AccountRole | "")}>
            <option value="">All roles</option>
            <option value="candidate">Candidate</option>
            <option value="editor">Editor</option>
            <option value="admin">Admin</option>
          </select>
          {users && <span className="data-table-count">{users.length} account(s)</span>}
        </div>

        {error && <p className="hint error">{error}</p>}
        {users === null && <Skeleton height={200} />}
        {users !== null && users.length === 0 && (
          <EmptyState icon="users" title="No accounts found" description="Try a different search or role filter." />
        )}
        {users !== null && users.length > 0 && (
          <div className="table-scroll table-cards">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Institution</th>
                  <th>Role</th>
                  <th className="no-print">
                    <span className="sr-only-th">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id}>
                    <td data-label="Name">{user.fullName}</td>
                    <td data-label="Email" className="mono">
                      {user.email}
                    </td>
                    <td data-label="Institution">{user.institution}</td>
                    <td data-label="Role">
                      <RoleBadge role={user.role} />
                    </td>
                    <td className="no-print">
                      <div className="row wrap">
                        {user.role === "candidate" && (
                          <button type="button" onClick={() => setPending({ user, kind: "promote" })}>
                            Promote to Editor
                          </button>
                        )}
                        {user.role === "editor" && (
                          <button
                            type="button"
                            className="btn-danger-ghost"
                            onClick={() => setPending({ user, kind: "demote" })}
                          >
                            Revoke to Candidate
                          </button>
                        )}
                        {user.role === "admin" && <span className="hint">Admin roles are managed manually.</span>}
                        {/* Independent of promote/demote above -- available to
                            any non-admin regardless of current role. The
                            server (handleDeleteUser) is what actually decides
                            whether it succeeds: it fails with a clear error if
                            this account has authored blog posts, since that's
                            public content, not personal data to cascade away. */}
                        {user.role !== "admin" && (
                          <button type="button" className="btn-danger-ghost" onClick={() => setPending({ user, kind: "delete" })}>
                            Delete
                          </button>
                        )}
                      </div>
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
        tone={pending?.kind === "promote" ? "default" : "danger"}
        title={
          pending?.kind === "promote"
            ? "Promote to Editor?"
            : pending?.kind === "demote"
              ? "Revoke Editor role?"
              : "Delete this account?"
        }
        confirmLabel={pending?.kind === "promote" ? "Promote" : pending?.kind === "demote" ? "Revoke" : "Delete permanently"}
        message={
          pending?.kind === "promote" ? (
            <>
              <strong>{pending.user.fullName}</strong> will be able to create, edit and submit blog posts for
              review. They will not gain access to user management or other admin functionality.
            </>
          ) : pending?.kind === "demote" ? (
            <>
              <strong>{pending.user.fullName}</strong> will lose Editor access immediately. Their existing draft and
              published posts are unaffected and remain attributed to them.
            </>
          ) : (
            <>
              <strong>{pending?.user.fullName}</strong>'s account will be permanently deleted -- this cannot be undone.
              Their test join requests and notifications are deleted with it. If they've ever been registered for a
              test, their exam results and certificate remain independently verifiable on-chain by roll number, but
              we'll no longer hold a record linking their name to it. If they've authored any blog posts, deletion
              will be refused until those are handled first.
            </>
          )
        }
      />
    </>
  );
}
