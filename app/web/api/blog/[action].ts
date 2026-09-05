import type { VercelRequest, VercelResponse } from "@vercel/node";
import { and, desc, eq, ilike } from "drizzle-orm";
import { db } from "../_db.js";
import { blogPosts, students, BLOG_POST_STATUSES, type BlogPostStatus } from "../../src/db/schema.js";
import { requireAccountRole } from "../_auth.js";
import { slugify, withRandomSuffix, SLUG_PATTERN } from "../../src/blogSlug.js";

/**
 * Everything blog-related, collapsed into one Vercel Function -- the
 * Hobby-plan 12-function cap is already fully spent by the app's other
 * routes (see api/auth/[action].ts's own comment on the same constraint),
 * so this is the last available slot. Unlike that file, this one
 * deliberately serves BOTH public, unauthenticated reads (list/get
 * published posts) AND authenticated, role-gated writes (create/edit/
 * publish/delete) -- the auth check happens per action below, not once
 * for the whole file.
 *
 * Publish-permission model (Editors vs Admins): an Editor may create,
 * save drafts, and edit their OWN posts while those posts are still
 * drafts. Only an Admin can flip a post to "published" or "unpublished",
 * and once a post is published an Editor can no longer edit it (only an
 * Admin can). This is an editorial-review gate -- "submit" a draft, an
 * Admin decides whether it goes live -- rather than Editors self-
 * publishing; Admin remains the sole moderation authority the rest of
 * this feature already assumes.
 */

function isKnownStatus(value: unknown): value is BlogPostStatus {
  return typeof value === "string" && (BLOG_POST_STATUSES as readonly string[]).includes(value);
}

function firstQueryValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function isUniqueViolation(err: unknown): boolean {
  return !!err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "23505";
}

/** The public-safe shape of a post row -- author name joined in, nothing else added. */
const POST_COLUMNS = {
  id: blogPosts.id,
  slug: blogPosts.slug,
  title: blogPosts.title,
  excerpt: blogPosts.excerpt,
  bodyMarkdown: blogPosts.bodyMarkdown,
  featuredImageUri: blogPosts.featuredImageUri,
  status: blogPosts.status,
  authorId: blogPosts.authorId,
  authorName: students.fullName,
  publishedAt: blogPosts.publishedAt,
  createdAt: blogPosts.createdAt,
  updatedAt: blogPosts.updatedAt,
};

function postsQuery() {
  return db().select(POST_COLUMNS).from(blogPosts).innerJoin(students, eq(blogPosts.authorId, students.id)).$dynamic();
}

/* ------------------------------------------------------------------------ */
/* Public reads -- no session required                                      */
/* ------------------------------------------------------------------------ */

async function handleListPublished(req: VercelRequest, res: VercelResponse) {
  const q = firstQueryValue(req.query.q as string | string[] | undefined)?.trim();
  const conditions = [eq(blogPosts.status, "published")];
  if (q) conditions.push(ilike(blogPosts.title, `%${q}%`));
  const rows = await postsQuery()
    .where(and(...conditions))
    .orderBy(desc(blogPosts.publishedAt));
  res.status(200).json(rows);
}

/**
 * Fetch one post by slug. A published post is visible to anyone; a
 * draft/unpublished post is 404'd for everyone except its own author or
 * an admin -- 404 rather than 403 so an anonymous visitor can't use this
 * to learn "a post with this slug exists but I can't see it" (same
 * hide-existence convention api/requests/[id]/cancel.ts already uses).
 */
async function handleGetPost(req: VercelRequest, res: VercelResponse) {
  const slug = firstQueryValue(req.query.slug as string | string[] | undefined);
  if (!slug) return void res.status(400).json({ error: "slug is required" });

  const [row] = await postsQuery().where(eq(blogPosts.slug, slug)).limit(1);
  if (!row) return void res.status(404).json({ error: "post not found" });
  if (row.status === "published") return void res.status(200).json(row);

  const caller = await requireAccountRole(req);
  const canSeeUnpublished = !!caller && (caller.role === "admin" || caller.studentId === row.authorId);
  if (!canSeeUnpublished) return void res.status(404).json({ error: "post not found" });
  res.status(200).json(row);
}

/* ------------------------------------------------------------------------ */
/* Authenticated reads                                                      */
/* ------------------------------------------------------------------------ */

/** For the edit form: fetch by id rather than slug. An editor may only fetch their own post; an admin may fetch any. */
async function handleGetPostById(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "editor" && caller.role !== "admin") {
    return void res.status(403).json({ error: "editor or admin access required" });
  }

  const id = firstQueryValue(req.query.id as string | string[] | undefined);
  if (!id) return void res.status(400).json({ error: "id is required" });

  const [row] = await postsQuery().where(eq(blogPosts.id, id)).limit(1);
  if (!row) return void res.status(404).json({ error: "post not found" });
  if (caller.role === "editor" && row.authorId !== caller.studentId) {
    return void res.status(403).json({ error: "you can only view your own posts" });
  }
  res.status(200).json(row);
}

async function handleMyPosts(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "editor" && caller.role !== "admin") {
    return void res.status(403).json({ error: "editor or admin access required" });
  }
  const rows = await postsQuery().where(eq(blogPosts.authorId, caller.studentId)).orderBy(desc(blogPosts.updatedAt));
  res.status(200).json(rows);
}

async function handleAllPosts(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const statusParam = firstQueryValue(req.query.status as string | string[] | undefined);
  const q = firstQueryValue(req.query.q as string | string[] | undefined)?.trim();

  const conditions = [];
  if (isKnownStatus(statusParam)) conditions.push(eq(blogPosts.status, statusParam));
  if (q) conditions.push(ilike(blogPosts.title, `%${q}%`));

  let query = postsQuery();
  if (conditions.length > 0) query = query.where(and(...conditions));
  const rows = await query.orderBy(desc(blogPosts.updatedAt));
  res.status(200).json(rows);
}

/* ------------------------------------------------------------------------ */
/* Mutations                                                                 */
/* ------------------------------------------------------------------------ */

type PostBody = {
  title?: string;
  slug?: string;
  excerpt?: string;
  bodyMarkdown?: string;
  featuredImageUri?: string | null;
};

async function handleCreate(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "editor" && caller.role !== "admin") {
    return void res.status(403).json({ error: "editor or admin access required" });
  }

  const body = (req.body ?? {}) as PostBody;
  const title = body.title?.trim();
  const bodyMarkdown = body.bodyMarkdown?.trim();
  if (!title) return void res.status(400).json({ error: "title is required" });
  if (!bodyMarkdown) return void res.status(400).json({ error: "post content is required" });

  let slugCandidate = body.slug?.trim().toLowerCase();
  if (slugCandidate && !SLUG_PATTERN.test(slugCandidate)) {
    return void res.status(400).json({ error: "slug must be lowercase letters, numbers and hyphens only" });
  }
  if (!slugCandidate) slugCandidate = slugify(title) || "post";

  const database = db();
  const values = {
    title,
    slug: slugCandidate,
    excerpt: body.excerpt?.trim() || null,
    bodyMarkdown,
    featuredImageUri: body.featuredImageUri || null,
    authorId: caller.studentId,
  };

  try {
    const [created] = await database.insert(blogPosts).values(values).returning({ id: blogPosts.id });
    res.status(201).json({ id: created.id, slug: values.slug });
  } catch (err) {
    // A caller-chosen slug collides -- 409, exactly as-is, so they can
    // pick a different one. An AUTO-generated slug (from the title)
    // instead gets one retry with a short random suffix before giving up,
    // since the caller never chose it and can't "fix" it themselves.
    if (isUniqueViolation(err) && !body.slug?.trim()) {
      const retrySlug = withRandomSuffix(slugCandidate);
      try {
        const [created] = await database
          .insert(blogPosts)
          .values({ ...values, slug: retrySlug })
          .returning({ id: blogPosts.id });
        res.status(201).json({ id: created.id, slug: retrySlug });
        return;
      } catch {
        // fall through to the generic 500 below
      }
    }
    if (isUniqueViolation(err)) {
      return void res.status(409).json({ error: "a post with this slug already exists" });
    }
    throw err;
  }
}

async function handleUpdate(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "editor" && caller.role !== "admin") {
    return void res.status(403).json({ error: "editor or admin access required" });
  }

  const id = firstQueryValue(req.query.id as string | string[] | undefined);
  if (!id) return void res.status(400).json({ error: "id is required" });

  const database = db();
  const [existing] = await database.select().from(blogPosts).where(eq(blogPosts.id, id)).limit(1);
  if (!existing) return void res.status(404).json({ error: "post not found" });

  if (caller.role === "editor") {
    if (existing.authorId !== caller.studentId) {
      return void res.status(403).json({ error: "you can only edit your own posts" });
    }
    if (existing.status !== "draft") {
      return void res.status(403).json({ error: "only an admin can edit a post once it has been published" });
    }
  }

  const body = (req.body ?? {}) as PostBody;
  const update: Partial<typeof blogPosts.$inferInsert> = { updatedAt: new Date() };
  if (body.title !== undefined) {
    const title = body.title.trim();
    if (!title) return void res.status(400).json({ error: "title is required" });
    update.title = title;
  }
  if (body.slug !== undefined) {
    const slug = body.slug.trim().toLowerCase();
    if (!SLUG_PATTERN.test(slug)) {
      return void res.status(400).json({ error: "slug must be lowercase letters, numbers and hyphens only" });
    }
    update.slug = slug;
  }
  if (body.excerpt !== undefined) update.excerpt = body.excerpt.trim() || null;
  if (body.bodyMarkdown !== undefined) {
    const content = body.bodyMarkdown.trim();
    if (!content) return void res.status(400).json({ error: "post content is required" });
    update.bodyMarkdown = content;
  }
  if (body.featuredImageUri !== undefined) update.featuredImageUri = body.featuredImageUri || null;

  try {
    await database.update(blogPosts).set(update).where(eq(blogPosts.id, id));
    res.status(200).json({ id });
  } catch (err) {
    if (isUniqueViolation(err)) return void res.status(409).json({ error: "a post with this slug already exists" });
    throw err;
  }
}

async function handlePublish(req: VercelRequest, res: VercelResponse, publish: boolean) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const id = firstQueryValue(req.query.id as string | string[] | undefined);
  if (!id) return void res.status(400).json({ error: "id is required" });

  const database = db();
  const [existing] = await database.select().from(blogPosts).where(eq(blogPosts.id, id)).limit(1);
  if (!existing) return void res.status(404).json({ error: "post not found" });

  if (publish) {
    if (existing.status === "published") return void res.status(409).json({ error: "post is already published" });
    // publishedAt is set only the first time -- an unpublish/republish
    // cycle keeps the post's original publish date, matching ordinary CMS
    // behaviour (see the schema's own doc comment).
    await database
      .update(blogPosts)
      .set({ status: "published", publishedAt: existing.publishedAt ?? new Date(), updatedAt: new Date() })
      .where(eq(blogPosts.id, id));
  } else {
    if (existing.status !== "published") return void res.status(409).json({ error: "post is not currently published" });
    await database.update(blogPosts).set({ status: "unpublished", updatedAt: new Date() }).where(eq(blogPosts.id, id));
  }
  res.status(200).json({ id, status: publish ? "published" : "unpublished" });
}

async function handleDelete(req: VercelRequest, res: VercelResponse) {
  const caller = await requireAccountRole(req);
  if (!caller) return void res.status(401).json({ error: "not signed in" });
  if (caller.role !== "admin") return void res.status(403).json({ error: "admin access required" });

  const id = firstQueryValue(req.query.id as string | string[] | undefined);
  if (!id) return void res.status(400).json({ error: "id is required" });

  const database = db();
  const [existing] = await database.select({ id: blogPosts.id }).from(blogPosts).where(eq(blogPosts.id, id)).limit(1);
  if (!existing) return void res.status(404).json({ error: "post not found" });

  await database.delete(blogPosts).where(eq(blogPosts.id, id));
  res.status(204).end();
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const raw = req.query.action;
  const action = Array.isArray(raw) ? raw[0] : raw;

  if (action === "posts" && req.method === "GET") return handleListPublished(req, res);
  if (action === "post" && req.method === "GET") return handleGetPost(req, res);
  if (action === "post-by-id" && req.method === "GET") return handleGetPostById(req, res);
  if (action === "my-posts" && req.method === "GET") return handleMyPosts(req, res);
  if (action === "all-posts" && req.method === "GET") return handleAllPosts(req, res);
  if (action === "create" && req.method === "POST") return handleCreate(req, res);
  if (action === "update" && req.method === "PATCH") return handleUpdate(req, res);
  if (action === "publish" && req.method === "POST") return handlePublish(req, res, true);
  if (action === "unpublish" && req.method === "POST") return handlePublish(req, res, false);
  if (action === "delete" && req.method === "DELETE") return handleDelete(req, res);

  res.status(404).json({ error: "not found" });
}
