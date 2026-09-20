/**
 * Featured-image upload for blog posts, reusing the exact same
 * content-addressed Vercel Blob store storage.ts already talks to for
 * the encrypted question paper (api/storage/[key].ts) -- not a second
 * image host. The only difference from storage.ts's own HttpStorage is
 * that an image upload passes its real MIME type and an authenticated
 * session, both of which that endpoint now accepts specifically for
 * recognized image types (see the comment there). "Authenticated" is
 * either a signed-in editor/admin OR a proven creator wallet -- the
 * latter is what lets src/brandLogo.ts (a creator's white-label logo,
 * uploaded during registration, before any approval) reuse this exact
 * upload path instead of duplicating it.
 */

const STORAGE_BASE = import.meta.env.DEV ? "/__storage" : "/api/storage";

const ALLOWED_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
// Mirrors the server's own cap in api/storage/[key].ts, which is itself
// held under Vercel's 4.5MB serverless request-body limit -- see the
// comment there. Checked here first so an oversized file fails instantly
// instead of after a long upload.
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Uploads `file` and returns its `store://<hash>` URI, the same shape `featuredImageUri` is stored as. */
export async function uploadFeaturedImage(file: File): Promise<{ uri: string }> {
  if (!ALLOWED_TYPES.has(file.type)) {
    throw new Error("Please choose a PNG, JPEG, WebP or GIF image.");
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error("Image is too large (max 4MB).");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  const key = toHex(new Uint8Array(digest));

  const res = await fetch(`${STORAGE_BASE}/${key}?contentType=${encodeURIComponent(file.type)}`, {
    method: "PUT",
    body: bytes as BodyInit,
    credentials: "include",
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let message = `image upload failed (${res.status})`;
    try {
      message = (JSON.parse(text) as { error?: string }).error || message;
    } catch {
      // non-JSON error body -- keep the generic message
    }
    throw new Error(message);
  }
  return { uri: `store://${key}` };
}

/** `store://<hash>` -> the URL an <img> can actually load, mirroring storage.ts's own base-path switch. */
export function featuredImageUrl(uri: string): string {
  const key = uri.replace(/^store:\/\//, "");
  return `${STORAGE_BASE}/${key}`;
}
