import { useEffect, useId, useRef, type ReactNode } from "react";
import Icon from "./Icon";

/** Everything that can hold keyboard focus, for the Tab-cycling below. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  dismissible?: boolean;
  /** Extra class on the dialog card, for the rare dialog that needs a different width (see `.modal-wide`). */
  className?: string;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  // Generated rather than hardcoded: `aria-labelledby` pointed at a
  // literal "modal-title" before, so two mounted dialogs produced
  // duplicate ids and a screen reader could resolve either one's label
  // for both.
  const titleId = useId();

  // Where focus was before the dialog opened, so it can be handed back on
  // close. Without this, dismissing a dialog drops focus to <body> and a
  // keyboard user restarts their Tab journey from the top of the page
  // rather than from the control they opened the dialog with.
  const restoreTo = useRef<HTMLElement | null>(null);

  // `onClose` is an inline arrow at nearly every call site, so it is a new
  // function identity on every render. Held in a ref and kept out of the
  // effect's dependency array below, because re-running that effect per
  // render would re-capture `restoreTo` (by then pointing at something
  // inside the dialog) and yank focus back to the first control on every
  // keystroke -- unusable in any dialog containing a text input, which
  // BatchRegisterModal is.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    restoreTo.current = document.activeElement as HTMLElement | null;

    // Move focus into the dialog: prefer its first real control so a
    // keyboard user can act immediately, falling back to the card itself
    // when there is nothing focusable inside.
    const first = cardRef.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? cardRef.current)?.focus();

    // The page behind a modal must not scroll -- on touch especially, a
    // scroll gesture over the backdrop otherwise moves the content
    // underneath while the dialog stays put.
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dismissible) {
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;

      // Focus trap. `aria-modal` tells assistive tech the rest of the page
      // is inert, but it does nothing for a sighted keyboard user: without
      // this, Tab walks straight out of the dialog into the page behind
      // it, where the focus ring is invisible under the backdrop and the
      // controls being focused are ones the dialog is meant to be
      // blocking.
      const focusable = Array.from(cardRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
      if (focusable.length === 0) return;
      const firstEl = focusable[0];
      const lastEl = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === firstEl || active === cardRef.current)) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && active === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    };

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      restoreTo.current?.focus();
    };
  }, [open, dismissible]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={() => dismissible && onClose()}>
      <div
        ref={cardRef}
        className={className ? `modal ${className}` : "modal"}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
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
