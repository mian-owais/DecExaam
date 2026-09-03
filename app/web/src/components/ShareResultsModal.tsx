import { useEffect, useMemo, useState } from "react";
import Modal from "./Modal";
import Icon from "./Icon";
import { buildClassSummary, buildShareSubject, canNativeShare, mailtoUrl, nativeShare, whatsappUrl } from "../shareResults";
import type { ShareContext } from "../shareResults";

type IconName = Parameters<typeof Icon>[0]["name"];

type ShareOption = {
  key: string;
  icon: IconName;
  label: string;
  description: string;
  tone?: "whatsapp" | "accent";
  /** A link channel (opens WhatsApp / the mail client) vs. a button channel (clipboard, print). */
  href?: string;
  onClick?: () => void;
};

/**
 * The one place a result sheet leaves DecExam.
 *
 * Every channel carries the *same* generated summary -- the figures in
 * the WhatsApp message, the e-mail body and the clipboard are one string
 * built by `buildClassSummary`, not three hand-assembled variants that
 * can drift apart. The exports (PDF, print, CSV) are handed in by the
 * page, since they render the live sheet rather than any text.
 */
export default function ShareResultsModal({
  open,
  onClose,
  context,
  onPrint,
  onDownloadPdf,
  onDownloadCsv,
}: {
  open: boolean;
  onClose: () => void;
  context: ShareContext;
  onPrint: () => void;
  onDownloadPdf: () => void;
  onDownloadCsv: () => void;
}) {
  const summary = useMemo(() => buildClassSummary(context), [context]);
  const subject = useMemo(() => buildShareSubject(context), [context]);
  const [status, setStatus] = useState<string | null>(null);

  // The confirmation is per-action, so a stale "Link copied" must not sit
  // under a later "Summary copied" -- and it should clear itself rather
  // than persisting for the life of the dialog.
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(null), 2600);
    return () => window.clearTimeout(timer);
  }, [status]);

  useEffect(() => {
    if (!open) setStatus(null);
  }, [open]);

  const copy = async (text: string, message: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus(message);
    } catch {
      // Clipboard is unavailable over plain HTTP and in some embedded
      // webviews. Saying so beats a button that silently does nothing.
      setStatus("Couldn't reach the clipboard -- select the summary above and copy it manually.");
    }
  };

  const sharePayload: ShareData = { title: subject, text: summary, url: context.url };
  const supportsNativeShare = canNativeShare(sharePayload);

  const options: ShareOption[] = [
    {
      key: "whatsapp",
      icon: "whatsapp",
      label: "WhatsApp",
      description: "Send the summary to a class or parents' group",
      tone: "whatsapp",
      href: whatsappUrl(summary),
    },
    {
      key: "email",
      icon: "mail",
      label: "Email",
      description: "Open a draft with the full result summary",
      href: mailtoUrl(subject, summary),
    },
    {
      key: "copy-link",
      icon: "link",
      label: "Copy link",
      description: "The live, verifiable result sheet",
      onClick: () => copy(context.url, "Link copied to clipboard."),
    },
    {
      key: "copy-summary",
      icon: "copy",
      label: "Copy summary",
      description: "Paste the text below anywhere",
      onClick: () => copy(summary, "Summary copied to clipboard."),
    },
    ...(supportsNativeShare
      ? [
          {
            key: "native",
            icon: "share" as IconName,
            label: "More apps",
            description: "Use your device's own share sheet",
            onClick: async () => {
              try {
                const shared = await nativeShare(sharePayload);
                if (shared) onClose();
              } catch {
                setStatus("Your device declined the share request -- try one of the options above.");
              }
            },
          },
        ]
      : []),
    {
      key: "pdf",
      icon: "file",
      label: "Download PDF",
      description: "Choose “Save as PDF” in the print dialog",
      tone: "accent",
      onClick: () => {
        onClose();
        onDownloadPdf();
      },
    },
    {
      key: "print",
      icon: "printer",
      label: "Print sheet",
      description: "Official layout, ready for the notice board",
      onClick: () => {
        onClose();
        onPrint();
      },
    },
    {
      key: "csv",
      icon: "download",
      label: "Download CSV",
      description: "Spreadsheet copy for records",
      onClick: () => {
        onClose();
        onDownloadCsv();
      },
    },
  ];

  return (
    <Modal open={open} onClose={onClose} title="Share results" className="modal-wide">
      <p className="hint">
        Anyone with this link can read and independently verify the result sheet -- no sign-in, no wallet. The
        summary below is generated from the figures on this page.
      </p>

      <div className="share-grid">
        {options.map((option) => {
          const body = (
            <>
              <span className="share-option-icon">
                <Icon name={option.icon} size={18} />
              </span>
              <span className="share-option-text">
                <span className="share-option-label">{option.label}</span>
                <span className="share-option-desc">{option.description}</span>
              </span>
            </>
          );
          const className = `share-option${option.tone ? ` share-option-${option.tone}` : ""}`;
          return option.href ? (
            <a
              key={option.key}
              className={className}
              href={option.href}
              target="_blank"
              rel="noreferrer noopener"
              onClick={() => setStatus(null)}
            >
              {body}
            </a>
          ) : (
            <button key={option.key} type="button" className={className} onClick={option.onClick}>
              {body}
            </button>
          );
        })}
      </div>

      <p className="modal-eyebrow">Message preview</p>
      {/* Read-only rather than disabled: a disabled textarea can't be
          selected, and manual selection is the fallback when the
          clipboard API is blocked. */}
      <textarea className="share-preview" value={summary} readOnly rows={10} spellCheck={false} />

      {status && (
        <div className="modal-status modal-status-success" role="status">
          <Icon name="check" size={16} />
          <p>{status}</p>
        </div>
      )}
    </Modal>
  );
}
