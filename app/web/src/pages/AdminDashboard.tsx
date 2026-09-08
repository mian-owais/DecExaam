import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import StatCard from "../components/StatCard";
import { fetchAllUsers, fetchCreatorRequests, type ManagedUser, type CreatorRequest } from "../adminApi";
import { fetchAllPosts, type BlogPost } from "../blogApi";

/** The Admin landing page -- headline counts, then the admin-only management areas. */
export default function AdminDashboard() {
  const [users, setUsers] = useState<ManagedUser[] | null>(null);
  const [posts, setPosts] = useState<BlogPost[] | null>(null);
  const [creators, setCreators] = useState<CreatorRequest[] | null>(null);

  useEffect(() => {
    fetchAllUsers()
      .then(setUsers)
      .catch(() => setUsers([]));
    fetchAllPosts()
      .then(setPosts)
      .catch(() => setPosts([]));
    fetchCreatorRequests({ status: "pending" })
      .then(setCreators)
      .catch(() => setCreators([]));
  }, []);

  const editorCount = users?.filter((u) => u.role === "editor").length ?? null;
  const adminCount = users?.filter((u) => u.role === "admin").length ?? null;
  const publishedCount = posts?.filter((p) => p.status === "published").length ?? null;
  const draftCount = posts?.filter((p) => p.status === "draft").length ?? null;
  const unpublishedCount = posts?.filter((p) => p.status === "unpublished").length ?? null;
  const pendingCreatorCount = creators?.length ?? null;

  const show = (n: number | null) => (n === null ? "…" : n);

  return (
    <>
      <section className="card">
        <PageHeader title="Admin dashboard" description="Account roles and blog content, all in one place." />

        <div className="stat-card-row">
          <StatCard icon="users" value={show(users?.length ?? null)} label="Registered accounts" />
          <StatCard icon="edit" tone="accent" value={show(editorCount)} label="Editors" />
          <StatCard icon="shield" tone="warning" value={show(adminCount)} label="Admins" />
          <StatCard icon="wallet" tone="warning" value={show(pendingCreatorCount)} label="Pending creator requests" />
        </div>
        <div className="stat-card-row">
          <StatCard icon="file" value={show(posts?.length ?? null)} label="Total posts" />
          <StatCard icon="check" tone="success" value={show(publishedCount)} label="Published" />
          <StatCard icon="edit" tone="neutral" value={show(draftCount)} label="Drafts" />
          <StatCard icon="fileX" tone="warning" value={show(unpublishedCount)} label="Unpublished" />
        </div>
      </section>

      <section className="card">
        <h2>Manage</h2>
        <div className="quick-action-grid">
          <Link className="quick-action-tile" to="/admin/users">
            <span className="quick-action-title">Users &amp; roles</span>
            <span className="hint">View every registered account, promote a candidate to Editor, or revoke one.</span>
          </Link>
          <Link className="quick-action-tile" to="/admin/creators">
            <span className="quick-action-title">Test creators</span>
            <span className="hint">Approve or reject creator requests, or remove an approved creator.</span>
          </Link>
          <Link className="quick-action-tile" to="/admin/blog">
            <span className="quick-action-title">Blog</span>
            <span className="hint">Create, edit, publish, unpublish or delete any post.</span>
          </Link>
        </div>
      </section>
    </>
  );
}
