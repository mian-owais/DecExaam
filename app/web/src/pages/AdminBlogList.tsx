import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import Tabs from "../components/Tabs";
import Skeleton from "../components/Skeleton";
import ConfirmModal from "../components/ConfirmModal";
import BlogPostTable from "../components/BlogPostTable";
import { useLog } from "../log";
import { describeError } from "../errors";
import {
  deletePost,
  fetchAllPosts,
  publishPost,
  unpublishPost,
  type BlogPost,
} from "../blogApi";
import type { BlogPostStatus } from "../db/schema";

type Tab = "all" | BlogPostStatus;

type PendingAction = { post: BlogPost; kind: "publish" | "unpublish" | "delete" };

/** Admin-only blog management: every post, filterable by status, with full publish/unpublish/delete authority. */
export default function AdminBlogList() {
  const { log } = useLog();
  const [tab, setTab] = useState<Tab>("all");
  const [q, setQ] = useState("");
  const [posts, setPosts] = useState<BlogPost[] | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = useCallback(() => {
    fetchAllPosts({ status: tab === "all" ? undefined : tab, q: q.trim() || undefined })
      .then(setPosts)
      .catch((err) => {
        log(`error: ${describeError(err)}`);
        setPosts([]);
      });
  }, [tab, q, log]);

  useEffect(() => {
    const timer = window.setTimeout(refresh, 300);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  const runPending = async () => {
    if (!pending) return;
    setBusyId(pending.post.id);
    try {
      if (pending.kind === "publish") await publishPost(pending.post.id);
      else if (pending.kind === "unpublish") await unpublishPost(pending.post.id);
      else await deletePost(pending.post.id);
      log(`"${pending.post.title}" ${pending.kind === "delete" ? "deleted" : pending.kind + "ed"}`);
      setPending(null);
      refresh();
    } catch (err) {
      log(`error: ${describeError(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <section className="card">
        <PageHeader
          title="Manage blog"
          description="Every post on the site -- create, edit, publish, unpublish or delete."
          actions={
            <Link className="btn-primary icon-button" to="/admin/blog/new">
              New post
            </Link>
          }
        />

        <Tabs
          tabs={[
            { key: "all", label: "All" },
            { key: "draft", label: "Drafts" },
            { key: "published", label: "Published" },
            { key: "unpublished", label: "Unpublished" },
          ]}
          active={tab}
          onChange={(key) => setTab(key as Tab)}
        />

        <div className="data-table-toolbar" style={{ marginTop: 14 }}>
          <input type="search" placeholder="Search by title" value={q} onChange={(e) => setQ(e.target.value)} />
          {posts && <span className="data-table-count">{posts.length} post(s)</span>}
        </div>

        {posts === null ? (
          <Skeleton height={200} />
        ) : (
          <BlogPostTable
            posts={posts}
            scope="all"
            editHrefFor={(post) => `/admin/blog/${post.id}/edit`}
            canPublish
            canDelete
            busyId={busyId}
            onPublish={(post) => setPending({ post, kind: "publish" })}
            onUnpublish={(post) => setPending({ post, kind: "unpublish" })}
            onDelete={(post) => setPending({ post, kind: "delete" })}
          />
        )}
      </section>

      <ConfirmModal
        open={!!pending}
        onClose={() => setPending(null)}
        onConfirm={runPending}
        busy={busyId === pending?.post.id}
        tone={pending?.kind === "delete" ? "danger" : "default"}
        title={
          pending?.kind === "publish"
            ? "Publish this post?"
            : pending?.kind === "unpublish"
              ? "Unpublish this post?"
              : "Delete this post?"
        }
        confirmLabel={
          pending?.kind === "publish" ? "Publish" : pending?.kind === "unpublish" ? "Unpublish" : "Delete"
        }
        message={
          pending?.kind === "publish" ? (
            <>
              <strong>{pending.post.title}</strong> will become visible on the public blog immediately.
            </>
          ) : pending?.kind === "unpublish" ? (
            <>
              <strong>{pending?.post.title}</strong> will be taken down from the public blog. Its link will stop
              working for visitors, though the post itself is kept and can be republished later.
            </>
          ) : (
            <>
              <strong>{pending?.post.title}</strong> will be permanently deleted. This cannot be undone.
            </>
          )
        }
      />
    </>
  );
}
