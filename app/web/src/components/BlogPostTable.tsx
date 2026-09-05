import { Link } from "react-router-dom";
import Icon from "./Icon";
import StatusBadge from "./StatusBadge";
import EmptyState from "./EmptyState";
import type { BlogPost } from "../blogApi";

/**
 * The shared row-rendering table for both the admin's "All posts" view
 * and an editor's "My posts" view -- one table, parameterized by which
 * columns/actions apply, so the two pages can't drift into two different
 * layouts for what is otherwise the same list.
 */
export default function BlogPostTable({
  posts,
  scope,
  editHrefFor,
  canPublish,
  canDelete,
  onPublish,
  onUnpublish,
  onDelete,
  busyId,
}: {
  posts: BlogPost[];
  /** "all" shows the Author column (admin); "mine" omits it (editor, since every row is already theirs). */
  scope: "all" | "mine";
  editHrefFor: (post: BlogPost) => string;
  canPublish: boolean;
  canDelete: boolean;
  onPublish?: (post: BlogPost) => void;
  onUnpublish?: (post: BlogPost) => void;
  onDelete?: (post: BlogPost) => void;
  /** The id of a post currently mid-action, so its row can show a busy state instead of the whole table locking up. */
  busyId?: string | null;
}) {
  if (posts.length === 0) {
    return (
      <EmptyState
        icon="edit"
        title="No posts here"
        description={scope === "mine" ? "Posts you create will show up here." : "No posts match the current filter."}
      />
    );
  }

  return (
    <div className="table-scroll table-cards">
      <table>
        <thead>
          <tr>
            <th>Title</th>
            <th>Status</th>
            {scope === "all" && <th>Author</th>}
            <th>Created</th>
            <th>Updated</th>
            <th className="no-print">
              <span className="sr-only-th">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {posts.map((post) => {
            const busy = busyId === post.id;
            return (
              <tr key={post.id}>
                <td data-label="Title">
                  <Link className="row-title-link" to={editHrefFor(post)}>
                    {post.title}
                  </Link>
                </td>
                <td data-label="Status">
                  <StatusBadge status={post.status} />
                </td>
                {scope === "all" && <td data-label="Author">{post.authorName}</td>}
                <td data-label="Created" className="hint">
                  {new Date(post.createdAt).toLocaleDateString()}
                </td>
                <td data-label="Updated" className="hint">
                  {new Date(post.updatedAt).toLocaleString()}
                </td>
                <td className="no-print">
                  <div className="row wrap" style={{ gap: 8 }}>
                    <Link className="table-action" to={editHrefFor(post)}>
                      Edit
                      <Icon name="arrowRight" size={14} />
                    </Link>
                    {canPublish && post.status !== "published" && (
                      <button type="button" disabled={busy} onClick={() => onPublish?.(post)}>
                        {busy ? "Working…" : "Publish"}
                      </button>
                    )}
                    {canPublish && post.status === "published" && (
                      <button type="button" disabled={busy} onClick={() => onUnpublish?.(post)}>
                        {busy ? "Working…" : "Unpublish"}
                      </button>
                    )}
                    {canDelete && (
                      <button type="button" className="btn-danger-ghost" disabled={busy} onClick={() => onDelete?.(post)}>
                        Delete
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
