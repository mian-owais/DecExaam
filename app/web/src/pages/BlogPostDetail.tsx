import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import EmptyState from "../components/EmptyState";
import Skeleton from "../components/Skeleton";
import BlogShareButtons from "../components/BlogShareButtons";
import BlogShell from "../components/BlogShell";
import { featuredImageUrl } from "../blogImages";
import { fetchPostBySlug, type BlogPost } from "../blogApi";
import { markdownToPlainText, renderMarkdown } from "../markdown";

/**
 * Public post detail page. `document.title`/meta-description are updated
 * here for the browser tab, history, and any crawler that does execute
 * JS -- this does NOT fix LinkedIn's share-preview card specifically,
 * since LinkedInBot doesn't run client-side JavaScript and this app has
 * no server-side rendering to hand it real Open Graph tags instead. The
 * share link and destination are still exactly correct either way; see
 * the fuller explanation in blogShare.ts's linkedinShareUrl doc comment.
 * A per-slug, bot-detected HTML shell would fix this properly and is a
 * deliberately scoped-out follow-up, not bundled into this feature.
 */
export default function BlogPostDetail() {
  const { slug } = useParams<{ slug: string }>();
  const [post, setPost] = useState<BlogPost | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!slug) return;
    setPost(null);
    setNotFound(false);
    setError(null);
    fetchPostBySlug(slug)
      .then(setPost)
      .catch((err) => {
        // "post not found" is the exact, only message api/blog/[action].ts's
        // handleGetPost sends on a 404 (see its own comment on why a
        // draft/unpublished post is hidden behind this same message rather
        // than a 403, so a visitor can't tell "doesn't exist" apart from
        // "exists but you can't see it").
        if (err instanceof Error && err.message === "post not found") setNotFound(true);
        else setError(err instanceof Error ? err.message : String(err));
      });
  }, [slug]);

  useEffect(() => {
    if (!post) return;
    const previousTitle = document.title;
    const pageTitle = `${post.title} · DecExam Blog`;
    const description = post.excerpt || markdownToPlainText(post.bodyMarkdown);
    const imageUrl = post.featuredImageUri ? new URL(featuredImageUrl(post.featuredImageUri), window.location.origin).href : null;

    document.title = pageTitle;

    // Every meta tag this page can usefully touch, restored to its
    // index.html default on unmount so navigating away (or to a
    // different post) doesn't leak one post's metadata onto the next
    // page. Selector -> value, built once so the restore loop below can
    // be symmetric with the update loop.
    const updates: [string, string][] = [
      ['meta[name="description"]', description],
      ['meta[property="og:title"]', pageTitle],
      ['meta[property="og:description"]', description],
      ['meta[name="twitter:title"]', pageTitle],
      ['meta[name="twitter:description"]', description],
      ...(imageUrl
        ? ([
            ['meta[property="og:image"]', imageUrl],
            ['meta[name="twitter:image"]', imageUrl],
          ] as [string, string][])
        : []),
    ];
    const previous = updates.map(([selector]) => document.querySelector(selector)?.getAttribute("content") ?? null);
    updates.forEach(([selector, value]) => document.querySelector(selector)?.setAttribute("content", value));

    return () => {
      document.title = previousTitle;
      updates.forEach(([selector], i) => {
        if (previous[i] !== null) document.querySelector(selector)?.setAttribute("content", previous[i]!);
      });
    };
  }, [post]);

  const html = useMemo(() => (post ? renderMarkdown(post.bodyMarkdown) : ""), [post]);

  if (notFound) {
    return (
      <BlogShell>
        <section className="card">
          <EmptyState
            icon="fileX"
            title="Post not found"
            description="This post may have been unpublished or removed, or the link may be incorrect."
          />
        </section>
      </BlogShell>
    );
  }

  if (error) {
    return (
      <BlogShell>
        <section className="card">
          <p className="hint error">{error}</p>
        </section>
      </BlogShell>
    );
  }

  if (!post) {
    return (
      <BlogShell>
        <section className="card">
          <Skeleton height={320} />
        </section>
      </BlogShell>
    );
  }

  return (
    <BlogShell>
      <article className="card blog-post-detail">
        {post.featuredImageUri && (
          <img src={featuredImageUrl(post.featuredImageUri)} alt="" className="blog-post-detail-image" />
        )}
        <h1 className="blog-post-detail-title">{post.title}</h1>
        <p className="blog-post-detail-meta">
          By {post.authorName}
          {post.publishedAt && ` · ${new Date(post.publishedAt).toLocaleDateString()}`}
        </p>

        <BlogShareButtons slug={post.slug} title={post.title} excerpt={post.excerpt ?? ""} />

        <div className="blog-body-content" dangerouslySetInnerHTML={{ __html: html }} />
      </article>
    </BlogShell>
  );
}
