import { Link, Outlet } from "react-router-dom";
import Icon from "./components/Icon";

/**
 * Results and certificates are meant to be independently verifiable by
 * anyone with the link -- not just someone who's already picked a role.
 * The regular app Layout requires a role (RequireRole redirects to
 * /login otherwise) and shows role-specific sidebar navigation that
 * doesn't apply to a cold visitor just checking a result. This is a
 * minimal standalone shell (a header, no sidebar, no wallet chrome) so
 * those two routes work the same for everyone, logged in or not.
 */
export default function PublicLayout() {
  return (
    <div className="public-shell">
      <header className="public-shell-header">
        <Link to="/login" className="public-shell-brand">
          <img src="/decexam-logo.png" alt="DecExam" className="public-shell-brand-logo" />
          DecExam
        </Link>
        <Link to="/login" className="public-shell-back">
          <Icon name="arrowRight" size={14} className="auth-back-link-icon" />
          Back to DecExam
        </Link>
      </header>
      <main className="app">
        <Outlet />
      </main>
    </div>
  );
}
