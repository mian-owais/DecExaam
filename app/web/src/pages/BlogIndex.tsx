import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import EmptyState from "../components/EmptyState";
import Skeleton from "../components/Skeleton";
import BlogShell from "../components/BlogShell";
import { featuredImageUrl } from "../blogImages";
import { fetchPublishedPosts, type BlogPost } from "../blogApi";
import { describeError } from "../errors";

/** Public, unauthenticated -- every published post, newest first. No session required, same as results/certificates. */
export default function BlogIndex() {
  const [posts, setPosts] = useState<BlogPost[] | null>(null);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      fetchPublishedPosts(q.trim() || undefined)
        .then(setPosts)
        .catch((err) => {
          setError(describeError(err));
          setPosts([]);
        });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [q]);

  return (
    <BlogShell>
      <section className="card">
        <PageHeader title="DecExam Blog" description="News, research and updates on exam integrity and DecExam itself." />

        <div className="data-table-toolbar">
          <input type="search" placeholder="Search posts" value={q} onChange={(e) => setQ(e.target.value)} />
          {posts && <span className="data-table-count">{posts.length} post(s)</span>}
        </div>

        {error && <p className="hint error">{error}</p>}
        {posts === null && <Skeleton height={220} />}
        {posts !== null && posts.length === 0 && (
          <EmptyState icon="file" title="No posts yet" description="Check back soon." />
        )}
        {posts !== null && posts.length > 0 && (
          <div className="blog-index-grid">
            {posts.map((post) => (
              <Link key={post.id} to={`/blog/${post.slug}`} className="blog-index-card">
                {post.featuredImageUri && (
                  <img src={featuredImageUrl(post.featuredImageUri)} alt="" className="blog-index-card-image" />
                )}
                <div className="blog-index-card-body">
                  <h3 className="blog-index-card-title">{post.title}</h3>
                  {post.excerpt && <p className="hint blog-index-card-excerpt">{post.excerpt}</p>}
                  <p className="blog-index-card-meta">
                    {post.authorName}
                    {post.publishedAt && ` · ${new Date(post.publishedAt).toLocaleDateString()}`}
                  </p>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </BlogShell>
  );
}
