import { useEffect, useRef, type ReactNode } from "react";
import Icon from "./Icon";

/**
 * Generic dialog primitive -- nothing like this existed before (the
 * session-close confirms in CreatorDashboard.tsx/RegisterStudents.tsx use
 * plain window.confirm(), and TakeTest.tsx's fullscreen gate is a one-off,
 * non-reusable div). `dismissible=false` is for a mid-transaction state
 * where closing the dialog shouldn't lose track of an in-flight signature.
 */
export default function Modal({
  open,
  onClose,
  title,
  children,
  dismissible = true,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  dismissible?: boolean;
}) {
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    cardRef.current?.focus();
    if (!dismissible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, dismissible, onClose]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={() => dismissible && onClose()}>
      <div
        ref={cardRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2 id="modal-title">{title}</h2>
          {dismissible && (
            <button type="button" className="modal-close" aria-label="Close" onClick={onClose}>
              <Icon name="x" size={16} />
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}
