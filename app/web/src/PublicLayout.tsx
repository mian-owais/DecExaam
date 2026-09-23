import { Suspense } from "react";
import { Link, NavLink, Outlet, useLocation, useParams, useSearchParams } from "react-router-dom";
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
  const { pda } = useParams<{ pda: string }>();
  const [searchParams] = useSearchParams();
  if (role !== null) return <Layout />;

  // Results and certificate are the two things a cold visitor -- no
  // role picked, no wallet -- can be handed a bare link to (an exam
  // outcome, or a certificate to check). Without this, someone sent a
  // /results link has no way to reach /certificate for the same student
  // short of editing the URL by hand, since Layout's own sidebar
  // equivalent (the "Test" nav group) only renders once a role is
  // picked. Carries the `roll` param across so the destination resolves
  // the same student, matching both pages' own ?roll= convention.
  const rollParam = searchParams.get("roll");
  const suffix = rollParam ? `?roll=${encodeURIComponent(rollParam)}` : "";

  return (
    <div className="public-shell">
      <header className="public-shell-header">
        <Link to="/login" className="public-shell-brand">
          <img src="/decexam-logo.png" alt="DecExam" className="public-shell-brand-logo" />
          DecExam
        </Link>
        {pda && (
          <nav className="public-shell-nav" aria-label="Certificate and results">
            <NavLink to={`/session/${pda}/results${suffix}`} className="public-shell-nav-link">
              Results
            </NavLink>
            <NavLink to={`/session/${pda}/certificate${suffix}`} className="public-shell-nav-link">
              Certificate
            </NavLink>
          </nav>
        )}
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
