import type { BlogPostStatus } from "./db/schema";

export type BlogPost = {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  bodyMarkdown: string;
  featuredImageUri: string | null;
  status: BlogPostStatus;
  authorId: string;
  authorName: string;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

async function asJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: unknown = undefined;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      if (!res.ok) throw new Error(`request failed (${res.status})`);
      throw new Error(`unexpected non-JSON response from ${res.url || "the server"} (${res.status})`);
    }
  }
  if (!res.ok) throw new Error((body as { error?: string } | undefined)?.error || `request failed (${res.status})`);
  return body as T;
}

function get<T>(url: string): Promise<T> {
  return fetch(url, { credentials: "include" }).then((r) => asJson<T>(r));
}

function send<T>(url: string, method: string, body?: unknown): Promise<T> {
  return fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "include",
  }).then((r) => asJson<T>(r));
}

export type PostInput = {
  title?: string;
  slug?: string;
  excerpt?: string;
  bodyMarkdown?: string;
  featuredImageUri?: string | null;
};

/** Public -- no session required. Every visitor, including anyone landing from a shared link, gets this. */
export const fetchPublishedPosts = (q?: string) =>
  get<BlogPost[]>(`/api/blog/posts${q ? `?q=${encodeURIComponent(q)}` : ""}`);

/** Public for a published post; 404s a draft/unpublished one unless the caller is its author or an admin. */
export const fetchPostBySlug = (slug: string) => get<BlogPost>(`/api/blog/post?slug=${encodeURIComponent(slug)}`);

/** Editor or admin -- the signed-in account's own posts, any status. */
export const fetchMyPosts = () => get<BlogPost[]>("/api/blog/my-posts");

/** For the edit form. An editor may only fetch their own post; an admin may fetch any. */
export const fetchPostById = (id: string) => get<BlogPost>(`/api/blog/post-by-id?id=${encodeURIComponent(id)}`);

export type AllPostsFilters = { status?: BlogPostStatus | ""; q?: string };

/** Admin only -- every post regardless of author. */
export function fetchAllPosts(filters: AllPostsFilters = {}): Promise<BlogPost[]> {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.q) params.set("q", filters.q);
  const query = params.toString();
  return get<BlogPost[]>(`/api/blog/all-posts${query ? `?${query}` : ""}`);
}

export const createPost = (input: PostInput) => send<{ id: string; slug: string }>("/api/blog/create", "POST", input);

export const updatePost = (id: string, input: PostInput) =>
  send<{ id: string }>(`/api/blog/update?id=${encodeURIComponent(id)}`, "PATCH", input);

export const publishPost = (id: string) =>
  send<{ id: string; status: BlogPostStatus }>(`/api/blog/publish?id=${encodeURIComponent(id)}`, "POST");

export const unpublishPost = (id: string) =>
  send<{ id: string; status: BlogPostStatus }>(`/api/blog/unpublish?id=${encodeURIComponent(id)}`, "POST");

export const deletePost = (id: string) =>
  fetch(`/api/blog/delete?id=${encodeURIComponent(id)}`, { method: "DELETE", credentials: "include" }).then(
    async (r) => {
      if (!r.ok) {
        const text = await r.text();
        let message = `request failed (${r.status})`;
        try {
          message = (JSON.parse(text) as { error?: string }).error || message;
        } catch {
          // non-JSON error body -- keep the generic message
        }
        throw new Error(message);
      }
    }
  );
