import { uploadFeaturedImage, featuredImageUrl } from "./blogImages";

/**
 * A creator's white-label logo -- a sibling of blogImages.ts, not a rename
 * of it (that file has four existing importers across the blog pages).
 * Delegates the actual PUT/content-hash mechanics to uploadFeaturedImage
 * rather than duplicating them; everything here is the extra validation a
 * logo specifically needs that a blog featured image doesn't.
 */

// Deliberately no `image/gif`, unlike blogImages.ts's own allowlist: an
// animated logo would animate in ClassResultSheet.tsx's plain <img> but
// freeze on frame 1 in certificateImage.ts's canvas render -- a visible
// inconsistency between the two surfaces this same file feeds, worse than
// just not allowing it.
const ALLOWED_LOGO_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
// Generous for a logo; well under blogImages.ts's 4MB (a blog hero image
// legitimately needs more headroom than a small brand mark).
export const MAX_LOGO_BYTES = 1 * 1024 * 1024;

const MIN_SHORT_SIDE_PX = 48;
const MAX_LONG_SIDE_PX = 4000;
const MAX_ASPECT_RATIO = 8;

/**
 * `store://<sha256hex>` -- the exact shape the server accepts (see
 * api/auth/[action].ts's BRAND_LOGO_URI_RE). Used defensively before ever
 * putting a `creators.brandLogoUri` value into an `<img src>` or a
 * `fetch()` -- a value that somehow reached the DB any other way (a stale
 * row, a manual edit) must never be treated as a loadable URL.
 */
export function isBrandLogoUri(value: unknown): value is string {
  return typeof value === "string" && /^store:\/\/[a-f0-9]{64}$/.test(value);
}

/** `store://<hash>` -> a loadable URL, or null if `uri` isn't a valid brand logo URI (see isBrandLogoUri above). */
export function brandLogoUrl(uri: string | null | undefined): string | null {
  if (!isBrandLogoUri(uri)) return null;
  return featuredImageUrl(uri);
}

/**
 * Type/size, then decoded dimensions -- rejects a file the certificate's
 * fixed-height header slot (certificateImage.ts) or the result sheet's
 * fitted-height letterhead (ClassResultSheet.tsx) can't reasonably lay
 * out: too small to read once shrunk, absurdly large, or so elongated a
 * fitted-height render would be a hairline. Returns an error message, or
 * undefined if the file is fine.
 */
export async function validateLogoFile(file: File): Promise<string | undefined> {
  if (!ALLOWED_LOGO_TYPES.has(file.type)) {
    return "Please choose a PNG, JPEG, or WebP image.";
  }
  if (file.size > MAX_LOGO_BYTES) {
    return "Logo is too large (max 1MB).";
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return "Couldn't read this image -- please choose a different file.";
  }
  try {
    const { width, height } = bitmap;
    const shortSide = Math.min(width, height);
    const longSide = Math.max(width, height);
    if (shortSide < MIN_SHORT_SIDE_PX) return "Logo is too small -- use an image at least 48px on its shortest side.";
    if (longSide > MAX_LONG_SIDE_PX) return "Logo is too large -- use an image no more than 4000px on its longest side.";
    if (longSide / shortSide > MAX_ASPECT_RATIO) return "Logo's proportions are too extreme -- use a less elongated image.";
    return undefined;
  } finally {
    bitmap.close();
  }
}

/** Validates, then uploads `file` and returns its `store://<hash>` URI. Throws with a user-facing message on either failure. */
export async function uploadBrandLogo(file: File): Promise<{ uri: string }> {
  const validationError = await validateLogoFile(file);
  if (validationError) throw new Error(validationError);
  return uploadFeaturedImage(file);
}
