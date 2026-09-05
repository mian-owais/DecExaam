/** A slug's shape everywhere it's validated -- lowercase kebab-case, no leading/trailing/doubled hyphens. */
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** "Paper Leaks: A Crisis?" -> "paper-leaks-a-crisis" -- the default slug when a post's author doesn't set one explicitly. */
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/** Appends a short random suffix, for the one-time retry after a slug collision (see api/blog/[action].ts). */
export function withRandomSuffix(slug: string): string {
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${slug}-${suffix}`;
}
