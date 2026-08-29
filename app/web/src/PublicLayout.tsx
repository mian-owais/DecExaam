import { Suspense } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import Icon from "./components/Icon";
import ErrorBoundary from "./components/ErrorBoundary";
import RouteFallback from "./components/RouteFallback";
import Layout from "./Layout";
import { useRole } from "./role";
import { useAutoRefresh } from "./useAutoRefresh";

/**
 * Results and certificates are meant to be independently verifiable by
 * anyone with the link -- not just someone who's already picked a role.
 * The regular app Layout requires a role (RequireRole redirects to
 * /login otherwise) and shows role-specific sidebar navigation that
 * doesn't apply to a cold visitor just checking a result. This is a
 * minimal standalone shell (a header, no sidebar, no wallet chrome) for
 * that cold-visitor case specifically.
 *
 * A logged-in user (role already set) gets the real app shell instead,
 * sidebar and all -- the minimal chrome is only for someone with no role
 * picked at all, not a rule that these two pages can never show a
 * sidebar. Layout itself renders its own <Outlet/>, which still resolves
 * to the same matched child route regardless of how many wrapper layers
 * sit above it.
 */
export default function PublicLayout() {
  // Called unconditionally (before the early return below) since a
  // logged-in visitor renders <Layout/> instead, which calls its own
  // copy of this same hook -- an anonymous visitor here can never be on
  // the exam-taking route anyway (RequireTaker guards it), so the
  // exclusion pattern this hook checks just never matches in that case.
  useAutoRefresh();
  const { pathname } = useLocation();
  const { role } = useRole();
  if (role !== null) return <Layout />;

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
        {/* Keyed by pathname for the same reason as in Layout.tsx. */}
        <ErrorBoundary key={pathname}>
          <Suspense fallback={<RouteFallback />}>
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </main>
    </div>
  );
}
