import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import Skeleton from "../components/Skeleton";
import BlogPostTable from "../components/BlogPostTable";
import { useLog } from "../log";
import { describeError } from "../errors";
import { fetchMyPosts, type BlogPost } from "../blogApi";

/**
 * An Editor's own posts, any status -- create, save drafts, and edit
 * while a post is still a draft. Publishing/unpublishing/deleting are
 * Admin-only (the editorial-review model, see api/blog/[action].ts's own
 * doc comment), so this table renders with both actions disabled -- an
 * Editor here can only ever reach Edit, never Publish or Delete.
 */
export default function EditorMyPosts() {
  const { log } = useLog();
  const [posts, setPosts] = useState<BlogPost[] | null>(null);

  const refresh = useCallback(() => {
    fetchMyPosts()
      .then(setPosts)
      .catch((err) => {
        log(`error: ${describeError(err)}`);
        setPosts([]);
      });
  }, [log]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return (
    <section className="card">
      <PageHeader
        title="My posts"
        description="Create a draft, edit it freely, then submit it -- an admin reviews and publishes it from there."
        actions={
          <Link className="btn-primary icon-button" to="/editor/blog/new">
            New post
          </Link>
        }
      />
      {posts === null ? (
        <Skeleton height={200} />
      ) : (
        <BlogPostTable
          posts={posts}
          scope="mine"
          editHrefFor={(post) => `/editor/blog/${post.id}/edit`}
          canPublish={false}
          canDelete={false}
        />
      )}
    </section>
  );
}
