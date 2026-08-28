import { Navigate } from "react-router-dom";
import { useRole } from "../role";

/**
 * "/" used to be its own landing page (a raw "paste a test pubkey" input
 * as the first thing a creator or taker saw after logging in) -- that
 * utility still exists (CreatorDashboard.tsx's "Open a test by pubkey",
 * for a wallet that's a signer but not the authority on a test), just no
 * longer as the *default* experience. A logged-in user's real home is
 * their dashboard; this just gets them there.
 */
export default function Home() {
  const { role } = useRole();
  if (role === null) return <Navigate to="/login" replace />;
  return <Navigate to={role === "creator" ? "/dashboard/creator" : "/student/dashboard"} replace />;
}
