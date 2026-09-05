/**
 * Blog post body rendering: Markdown source -> sanitized HTML.
 *
 * `marked` (parsing) + `dompurify` (sanitizing the output before it ever
 * reaches `dangerouslySetInnerHTML`) are the one deliberate exception to
 * this app's usual "hand-roll it, avoid a dependency" habit (see the
 * hand-rolled Icon set, the hand-rolled CSV writer) -- correctly
 * sanitizing arbitrary author-supplied HTML is a real, well-documented
 * security problem, not a cosmetic one, and is exactly the kind of
 * narrow, single-purpose, widely-audited library worth pulling in rather
 * than reimplementing.
 *
 * Client-side only: this module is never imported by anything under
 * api/, and the post's `bodyMarkdown` is always stored as plain Markdown
 * source, never pre-rendered -- rendering happens fresh wherever it's
 * displayed (the post detail page, the editor's live preview).
 */

import { marked } from "marked";
import DOMPurify from "dompurify";

marked.setOptions({ breaks: true, gfm: true });

/** Markdown source -> sanitized, `dangerouslySetInnerHTML`-safe HTML string. */
export function renderMarkdown(source: string): string {
  const html = marked.parse(source, { async: false });
  return DOMPurify.sanitize(html);
}

/** A short, plain-text teaser for share text/meta descriptions -- strips all Markdown syntax rather than rendering and re-stripping HTML. */
export function markdownToPlainText(source: string, maxLength = 200): string {
  const stripped = source
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped.length > maxLength ? `${stripped.slice(0, maxLength - 1)}…` : stripped;
}
