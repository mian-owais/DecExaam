import { lazy, Suspense } from "react";
import { Navigate } from "react-router-dom";
import RouteFallback from "../components/RouteFallback";
import { useRole } from "../role";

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
 */
export default function Home() {
  const { role } = useRole();
  if (role === null) return <Navigate to="/login" replace />;

  return (
    <Suspense fallback={<RouteFallback />}>
      {role === "creator" ? <CreatorHome /> : <TakerHome />}
    </Suspense>
  );
}
