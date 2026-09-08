import { lazy, Suspense } from "react";
import { Navigate } from "react-router-dom";
import RouteFallback from "../components/RouteFallback";
import { useRole } from "../role";
import { useStudentAuth } from "../studentAuth";

const CreatorHome = lazy(() => import("./CreatorHome"));
const TakerHome = lazy(() => import("./TakerHome"));

/**
 * Every wallet/test a creator has run, or every test a taker has sat --
 * `/` used to be a plain redirect straight into the dashboard (that
 * utility still exists: `CreatorDashboard.tsx`'s "Open a test by pubkey",
 * for a wallet that's a signer but not the authority on a test). Split
 * into two lazy chunks, not one file with an if/else, so a taker never
 * downloads the creator's cross-session aggregation code and vice versa --
 * matching every other route in App.tsx, which is already one chunk per
 * page.
 *
 * An Editor/Admin account (studentAuth.tsx) is checked first and routed
 * straight to their own dashboard instead: role.tsx's wallet-role is an
 * orthogonal axis (see Layout.tsx's own doc comment on this), so an
 * Editor/Admin who never touched the creator/taker picker would
 * otherwise hit the `role === null` redirect to /login below -- or, if
 * they did pick one (e.g. the "Admin or Editor? Log in here" button sets
 * "taker" as a side effect of satisfying /student/login's own guard),
 * land on TakerHome, content entirely irrelevant to what they're here to
 * do. Sidebar-only navigation (Layout.tsx) already hides every
 * creator/taker link for these two roles; this keeps "Home" consistent
 * with that rather than being the one link that still dead-ends into it.
 */
export default function Home() {
  const { role } = useRole();
  const { student } = useStudentAuth();
  if (student?.role === "editor") return <Navigate to="/editor" replace />;
  if (student?.role === "admin") return <Navigate to="/admin" replace />;
  if (role === null) return <Navigate to="/login" replace />;

  return (
    <Suspense fallback={<RouteFallback />}>
      {role === "creator" ? <CreatorHome /> : <TakerHome />}
    </Suspense>
  );
}
