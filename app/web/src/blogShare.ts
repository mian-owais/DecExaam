/**
 * Sharing a published blog post -- LinkedIn, X/Twitter and copy-link.
 * Mirrors shareResults.ts's shape (one small function per channel URL, no
 * shared state), the same pattern ShareResultsModal.tsx already builds
 * on for exam results.
 */

/** The canonical, shareable URL for a post -- always absolute, since this is what leaves the app entirely. */
export function blogPostUrl(slug: string): string {
  return `${window.location.origin}/blog/${slug}`;
}

/**
 * LinkedIn's official share mechanism. Its `url` param is effectively the
 * only reliable one: the preview card LinkedIn renders (title/description/
 * image) is derived server-side by LinkedInBot crawling the target URL's
 * Open Graph tags, not from any query-string text here, and that crawler
 * does not execute client-side JavaScript. Since this app has no
 * server-side rendering, a `document.head` meta tag set from React
 * (see BlogPostDetail.tsx) is invisible to it -- the share action and
 * destination URL are still exactly correct, but LinkedIn's preview card
 * may show generic/fallback data instead of this post's specific title,
 * description and image. Fixing that would need a bot-user-agent-detection
 * HTML shell rendered per slug, deliberately out of scope here (see the
 * comment on BlogPostDetail.tsx's meta-tag effect).
 */
export function linkedinShareUrl(postUrl: string): string {
  return `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(postUrl)}`;
}

/** X's official web intent -- unlike LinkedIn's, this DOES accept both the URL and the compose text directly, client-side, no API key. */
export function twitterShareUrl(postUrl: string, text: string): string {
  return `https://twitter.com/intent/tweet?url=${encodeURIComponent(postUrl)}&text=${encodeURIComponent(text)}`;
}

/** Opens a share intent in a new tab without ever navigating the current one away. */
export function openShareWindow(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}
