import { useLog } from "../log";
import Icon from "./Icon";

/**
 * Renders every log() call as a visible, auto-dismissing toast. Before this
 * existed, log() only ever wrote to a state array nothing rendered -- every
 * action across the app (register, commit, submit, errors included) gave
 * zero visual feedback. Mounted once at the app root (see main.tsx) so it
 * covers every page without each one needing its own notification UI.
 */
export default function ToastStack() {
  const { toasts, dismissToast } = useLog();

  if (toasts.length === 0) return null;

  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`}>
          <span className="toast-icon">
            <Icon name={t.tone === "error" ? "alert" : t.tone === "info" ? "info" : "check"} size={16} />
          </span>
          <p className="toast-message">{t.message.replace(/^(error|info):\s*/i, "")}</p>
          <button type="button" className="toast-dismiss" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            <Icon name="x" size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
