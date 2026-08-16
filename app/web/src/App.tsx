import type { ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import Layout from "./Layout";
import Home from "./pages/Home";
import Login from "./pages/Login";
import CreatorRegister from "./pages/CreatorRegister";
import CreatorLogin from "./pages/CreatorLogin";
import TakerRegister from "./pages/TakerRegister";
import TakerLogin from "./pages/TakerLogin";
import CreateSession from "./pages/CreateSession";
import SessionDashboard from "./pages/SessionDashboard";
import RegisterStudents from "./pages/RegisterStudents";
import JoinSession from "./pages/JoinSession";
import RegisterSelf from "./pages/RegisterSelf";
import TakeTest from "./pages/TakeTest";
import ResultsPage from "./pages/ResultsPage";
import CertificatePage from "./pages/CertificatePage";
import AuditLog from "./pages/AuditLog";
import { useRole } from "./role";

/** No role chosen yet (fresh visit, or after "switch role") -- send to the login/role picker before anything else. */
function RequireRole({ children }: { children: ReactNode }) {
  const { role } = useRole();
  if (role === null) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

/**
 * Authority-only pages (create a session, the dashboard, bulk student
 * registration). A test taker landing here -- typed the URL, followed an
 * old link -- is bounced back to their own home rather than shown a wall
 * they can't do anything with. This is a UI convenience only, not the
 * real access boundary: the program's own `has_one = authority` checks
 * are what actually stop an unauthorized signer on-chain.
 */
function RequireCreator({ children }: { children: ReactNode }) {
  const { role } = useRole();
  if (role !== "creator") return <Navigate to="/" replace />;
  return <>{children}</>;
}

/**
 * The reverse of RequireCreator: taker-only pages (browsing/registering
 * for a test, taking it) aren't meaningful actions for the authority
 * running the exam, so a creator landing here is bounced back to their
 * own home the same way. Same caveat -- UI convenience, not the real
 * boundary.
 */
function RequireTaker({ children }: { children: ReactNode }) {
  const { role } = useRole();
  if (role !== "taker") return <Navigate to="/" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        element={
          <RequireRole>
            <Layout />
          </RequireRole>
        }
      >
        <Route path="/" element={<Home />} />
        <Route
          path="/register/creator"
          element={
            <RequireCreator>
              <CreatorRegister />
            </RequireCreator>
          }
        />
        <Route
          path="/login/creator"
          element={
            <RequireCreator>
              <CreatorLogin />
            </RequireCreator>
          }
        />
        <Route path="/register/taker" element={<TakerRegister />} />
        <Route path="/login/taker" element={<TakerLogin />} />
        <Route
          path="/create"
          element={
            <RequireCreator>
              <CreateSession />
            </RequireCreator>
          }
        />
        <Route
          path="/join"
          element={
            <RequireTaker>
              <JoinSession />
            </RequireTaker>
          }
        />
        <Route
          path="/session/:pda"
          element={
            <RequireCreator>
              <SessionDashboard />
            </RequireCreator>
          }
        />
        <Route
          path="/session/:pda/register"
          element={
            <RequireCreator>
              <RegisterStudents />
            </RequireCreator>
          }
        />
        <Route
          path="/session/:pda/join"
          element={
            <RequireTaker>
              <RegisterSelf />
            </RequireTaker>
          }
        />
        <Route
          path="/session/:pda/take"
          element={
            <RequireTaker>
              <TakeTest />
            </RequireTaker>
          }
        />
        <Route path="/session/:pda/results" element={<ResultsPage />} />
        <Route path="/session/:pda/certificate" element={<CertificatePage />} />
        <Route
          path="/session/:pda/audit"
          element={
            <RequireCreator>
              <AuditLog />
            </RequireCreator>
          }
        />
      </Route>
    </Routes>
  );
}
