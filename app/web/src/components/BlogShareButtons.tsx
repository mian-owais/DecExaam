import { useEffect, useState } from "react";
import Icon from "./Icon";
import { blogPostUrl, linkedinShareUrl, openShareWindow, twitterShareUrl } from "../blogShare";

/**
 * Direct, inline share buttons for a published post -- not behind a
 * modal, per the requirement that these be immediately clickable on the
 * post itself. Same `.share-grid`/`.share-option` visual language
 * ShareResultsModal.tsx uses inside its dialog, just rendered plainly on
 * the page instead, and the same "button with a briefly-swapped icon/
 * label" feedback that component's copy-link option uses.
 */
export default function BlogShareButtons({ slug, title, excerpt }: { slug: string; title: string; excerpt: string }) {
  const [url, setUrl] = useState("");
  // window.location.origin is only meaningful client-side; computed in an
  // effect rather than at module scope so this component still renders
  // correctly during any future SSR/prerender pass.
  useEffect(() => setUrl(blogPostUrl(slug)), [slug]);

  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard permission denied/unavailable -- nothing meaningful to recover into.
    }
  };

  const shareText = excerpt ? `${title} — ${excerpt}` : title;

  return (
    <div className="share-grid share-grid-compact">
      <a className="share-option" href={linkedinShareUrl(url)} target="_blank" rel="noreferrer noopener">
        <span className="share-option-icon">
          <Icon name="linkedin" size={18} />
        </span>
        <span className="share-option-text">
          <span className="share-option-label">Share on LinkedIn</span>
          <span className="share-option-desc">Opens LinkedIn's share dialog in a new tab</span>
        </span>
      </a>
      <button type="button" className="share-option" onClick={() => openShareWindow(twitterShareUrl(url, shareText))}>
        <span className="share-option-icon">
          <Icon name="socialX" size={18} />
        </span>
        <span className="share-option-text">
          <span className="share-option-label">Share on X</span>
          <span className="share-option-desc">Opens a pre-filled post, in a new tab</span>
        </span>
      </button>
      <button type="button" className="share-option" onClick={handleCopy}>
        <span className="share-option-icon">
          <Icon name={copied ? "check" : "link"} size={18} />
        </span>
        <span className="share-option-text">
          <span className="share-option-label">{copied ? "Link copied" : "Copy link"}</span>
          <span className="share-option-desc">The direct URL to this post</span>
        </span>
      </button>
    </div>
  );
}
