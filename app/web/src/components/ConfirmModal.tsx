import type { ReactNode } from "react";
import Modal from "./Modal";

/**
 * A single generic confirmation dialog, reused for every promote/demote/
 * publish/unpublish/delete confirmation in the admin and editor UIs,
 * rather than five bespoke dialogs -- built on Modal.tsx exactly as
 * ShareResultsModal.tsx already demonstrates.
 */
export default function ConfirmModal({
  open,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel,
  tone = "default",
  busy = false,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: ReactNode;
  confirmLabel: string;
  /** "danger" styles the confirm button as a destructive action (delete, unpublish). */
  tone?: "default" | "danger";
  /** Disables both buttons and swaps the confirm label while the action is in flight. */
  busy?: boolean;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} dismissible={!busy}>
      <div className="confirm-modal-body">{message}</div>
      <div className="row wrap confirm-modal-actions">
        <button type="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className={tone === "danger" ? "btn-danger" : "btn-primary"}
          onClick={onConfirm}
          disabled={busy}
        >
          {busy ? "Working…" : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
