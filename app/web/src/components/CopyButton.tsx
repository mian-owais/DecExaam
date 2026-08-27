import { useState } from "react";
import Icon from "./Icon";

/** Tiny icon button that copies `text` to the clipboard, swapping to a checkmark briefly as feedback. */
export default function CopyButton({ text, label = "copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const handleClick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard permission denied or unavailable -- nothing meaningful to recover into.
    }
  };

  return (
    <button
      type="button"
      className="copy-button"
      onClick={handleClick}
      title={copied ? "Copied" : label}
      aria-label={copied ? "Copied" : label}
    >
      <Icon name={copied ? "check" : "copy"} size={14} />
    </button>
  );
}
