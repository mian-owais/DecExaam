import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import PageHeader from "../components/PageHeader";
import Skeleton from "../components/Skeleton";
import StatusBadge from "../components/StatusBadge";
import ConfirmModal from "../components/ConfirmModal";
import { useLog } from "../log";
import { useStudentAuth } from "../studentAuth";
import { describeError } from "../errors";
import { slugify } from "../blogSlug";
import { renderMarkdown } from "../markdown";
import { featuredImageUrl, uploadFeaturedImage } from "../blogImages";
import {
  createPost,
  deletePost,
  fetchPostById,
  publishPost,
  unpublishPost,
  updatePost,
  type BlogPost,
} from "../blogApi";

type ConfirmKind = "publish" | "unpublish" | "delete" | null;

/**
 * Shared create/edit form for both the admin (/admin/blog/...) and editor
 * (/editor/blog/...) routes -- one form, its available actions driven by
 * the signed-in account's own role rather than which URL prefix was used
 * to reach it, so the same component is correct regardless of route.
 */
export default function BlogPostForm() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { student } = useStudentAuth();
  const { log } = useLog();
  const isNew = !id;
  const isAdmin = student?.role === "admin";

  const [post, setPost] = useState<BlogPost | null>(null);
  const [loading, setLoading] = useState(!isNew);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [excerpt, setExcerpt] = useState("");
  const [bodyMarkdown, setBodyMarkdown] = useState("");
  const [featuredImageUri, setFeaturedImageUri] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmKind>(null);

  useEffect(() => {
    if (isNew || !id) return;
    setLoading(true);
    fetchPostById(id)
      .then((p) => {
        setPost(p);
        setTitle(p.title);
        setSlug(p.slug);
        setSlugTouched(true);
        setExcerpt(p.excerpt ?? "");
        setBodyMarkdown(p.bodyMarkdown);
        setFeaturedImageUri(p.featuredImageUri);
      })
      .catch((err) => setLoadError(describeError(err)))
      .finally(() => setLoading(false));
  }, [id, isNew]);

  /** Re-reads the post after a publish/unpublish so the status badge and action buttons reflect the new state. */
  const reloadPost = () => {
    if (!id) return;
    fetchPostById(id)
      .then(setPost)
      .catch((err) => log(`error: ${describeError(err)}`));
  };

  // An editor may only edit their own post, and only while it is still a
  // draft -- the backend enforces this independently (api/blog/[action].ts's
  // handleUpdate), but the form should say so up front rather than let
  // someone fill in changes a save will then reject.
  const readOnly = !isNew && !isAdmin && post !== null && post.status !== "draft";
  const preview = useMemo(() => renderMarkdown(bodyMarkdown), [bodyMarkdown]);

  const handleTitleChange = (value: string) => {
    setTitle(value);
    if (!slugTouched) setSlug(slugify(value));
  };

  const handleImageChange = async (file: File | null) => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const { uri } = await uploadFeaturedImage(file);
      setFeaturedImageUri(uri);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setUploading(false);
    }
  };

  const backToList = () => navigate(isAdmin ? "/admin/blog" : "/editor");

  const handleSave = async () => {
    if (!title.trim() || !bodyMarkdown.trim()) {
      setError("Title and content are both required.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const input = { title, slug: slugTouched ? slug : undefined, excerpt, bodyMarkdown, featuredImageUri };
      if (isNew) {
        await createPost(input);
        log(`"${title}" saved as a draft`);
      } else if (id) {
        await updatePost(id, input);
        log(`"${title}" saved`);
      }
      backToList();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSaving(false);
    }
  };

  const runConfirm = async () => {
    if (!id || !confirm) return;
    setSaving(true);
    try {
      if (confirm === "publish") await publishPost(id);
      else if (confirm === "unpublish") await unpublishPost(id);
      else await deletePost(id);
      log(`"${title}" ${confirm === "delete" ? "deleted" : `${confirm}ed`}`);
      setConfirm(null);
      if (confirm === "delete") backToList();
      else reloadPost();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <section className="card">
        <Skeleton height={320} />
      </section>
    );
  }

  if (loadError) {
    return (
      <section className="card">
        <PageHeader title="Post not found" />
        <p className="hint error">{loadError}</p>
      </section>
    );
  }

  return (
    <>
      <section className="card">
        <PageHeader
          title={isNew ? "New post" : "Edit post"}
          description={post ? <StatusBadge status={post.status} /> : undefined}
          actions={
            <>
              {!isNew && isAdmin && post?.status !== "published" && (
                <button type="button" onClick={() => setConfirm("publish")}>
                  Publish
                </button>
              )}
              {!isNew && isAdmin && post?.status === "published" && (
                <button type="button" onClick={() => setConfirm("unpublish")}>
                  Unpublish
                </button>
              )}
              {!isNew && isAdmin && (
                <button type="button" className="btn-danger-ghost" onClick={() => setConfirm("delete")}>
                  Delete
                </button>
              )}
            </>
          }
        />

        {readOnly && (
          <p className="hint error">
            This post has already been submitted and can no longer be edited here. Contact an admin for changes.
          </p>
        )}

        <div className="reg-field">
          <label htmlFor="post-title">Title</label>
          <input
            id="post-title"
            value={title}
            disabled={readOnly}
            onChange={(e) => handleTitleChange(e.target.value)}
          />
        </div>

        <div className="reg-field">
          <label htmlFor="post-slug">URL slug</label>
          <input
            id="post-slug"
            className="mono"
            value={slug}
            disabled={readOnly}
            onChange={(e) => {
              setSlug(e.target.value.toLowerCase());
              setSlugTouched(true);
            }}
          />
          <p className="hint">decexam.app/blog/{slug || "…"}</p>
        </div>

        <div className="reg-field">
          <label htmlFor="post-excerpt">Excerpt</label>
          <input
            id="post-excerpt"
            value={excerpt}
            disabled={readOnly}
            placeholder="A one-sentence summary shown on the blog index and in share previews"
            onChange={(e) => setExcerpt(e.target.value)}
          />
        </div>

        <div className="reg-field">
          <label htmlFor="post-image">Featured image</label>
          {featuredImageUri && (
            <img src={featuredImageUrl(featuredImageUri)} alt="" className="blog-form-image-preview" />
          )}
          {!readOnly && (
            <input
              id="post-image"
              type="file"
              className="file-input"
              accept="image/png,image/jpeg,image/webp,image/gif"
              disabled={uploading}
              onChange={(e) => handleImageChange(e.target.files?.[0] ?? null)}
            />
          )}
          {uploading && <p className="hint">Uploading…</p>}
        </div>

        <div className="blog-form-editor">
          <div className="reg-field">
            <label htmlFor="post-body">Content (Markdown)</label>
            <textarea
              id="post-body"
              className="blog-form-textarea"
              value={bodyMarkdown}
              disabled={readOnly}
              onChange={(e) => setBodyMarkdown(e.target.value)}
              rows={18}
            />
          </div>
          <div>
            <p className="modal-eyebrow">Preview</p>
            <div className="blog-body-content blog-form-preview" dangerouslySetInnerHTML={{ __html: preview }} />
          </div>
        </div>

        {error && <p className="hint error">{error}</p>}

        <div className="row wrap" style={{ marginTop: 12 }}>
          <button type="button" onClick={backToList} disabled={saving}>
            Cancel
          </button>
          {!readOnly && (
            <button type="button" className="btn-primary" onClick={handleSave} disabled={saving}>
              {saving ? "Saving…" : isNew ? "Save draft" : "Save"}
            </button>
          )}
        </div>
      </section>

      <ConfirmModal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        onConfirm={runConfirm}
        busy={saving}
        tone={confirm === "delete" ? "danger" : "default"}
        title={confirm === "publish" ? "Publish this post?" : confirm === "unpublish" ? "Unpublish this post?" : "Delete this post?"}
        confirmLabel={confirm === "publish" ? "Publish" : confirm === "unpublish" ? "Unpublish" : "Delete"}
        message={
          confirm === "publish" ? (
            <>This post will become visible on the public blog immediately.</>
          ) : confirm === "unpublish" ? (
            <>This post will be taken down from the public blog. It can be republished later.</>
          ) : (
            <>This post will be permanently deleted. This cannot be undone.</>
          )
        }
      />
    </>
  );
}
