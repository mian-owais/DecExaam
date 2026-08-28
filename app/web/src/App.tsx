import type { ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import Layout from "./Layout";
import PublicLayout from "./PublicLayout";
import Home from "./pages/Home";
import Login from "./pages/Login";
import Guide from "./pages/Guide";
import CreatorLogin from "./pages/CreatorLogin";
import CreatorDashboard from "./pages/CreatorDashboard";
import TakerLogin from "./pages/TakerLogin";
import CreateSession from "./pages/CreateSession";
import SessionDashboard from "./pages/SessionDashboard";
import RegisterStudents from "./pages/RegisterStudents";
import JoinSession from "./pages/JoinSession";
import TakeTest from "./pages/TakeTest";
import ResultsPage from "./pages/ResultsPage";
import CertificatePage from "./pages/CertificatePage";
import AuditLog from "./pages/AuditLog";
import StudentRegister from "./pages/StudentRegister";
import StudentLogin from "./pages/StudentLogin";
import StudentDashboard from "./pages/StudentDashboard";
import TestJoinConfirm from "./pages/TestJoinConfirm";
import TeacherRegistrationRequests from "./pages/TeacherRegistrationRequests";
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
      <Route path="/guide" element={<Guide />} />
      <Route
        element={
          <RequireRole>
            <Layout />
          </RequireRole>
        }
      >
        <Route path="/" element={<Home />} />
        <Route
          path="/login/creator"
          element={
            <RequireCreator>
              <CreatorLogin />
            </RequireCreator>
          }
        />
        <Route
          path="/dashboard/creator"
          element={
            <RequireCreator>
              <CreatorDashboard />
            </RequireCreator>
          }
        />
        <Route path="/login/taker" element={<TakerLogin />} />
        <Route
          path="/student/register"
          element={
            <RequireTaker>
              <StudentRegister />
            </RequireTaker>
          }
        />
        <Route
          path="/student/login"
          element={
            <RequireTaker>
              <StudentLogin />
            </RequireTaker>
          }
        />
        <Route
          path="/student/dashboard"
          element={
            <RequireTaker>
              <StudentDashboard />
            </RequireTaker>
          }
        />
        <Route
          path="/student/tests/:pda/join"
          element={
            <RequireTaker>
              <TestJoinConfirm />
            </RequireTaker>
          }
        />
        <Route
          path="/session/:pda/requests"
          element={
            <RequireCreator>
              <TeacherRegistrationRequests />
            </RequireCreator>
          }
        />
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
          path="/session/:pda/take"
          element={
            <RequireTaker>
              <TakeTest />
            </RequireTaker>
          }
        />
        <Route
          path="/session/:pda/audit"
          element={
            <RequireCreator>
              <AuditLog />
            </RequireCreator>
          }
        />
      </Route>

      {/* Results and certificates are independently verifiable by anyone
          with the link -- no role, no sidebar, see PublicLayout.tsx. */}
      <Route element={<PublicLayout />}>
        <Route path="/session/:pda/results" element={<ResultsPage />} />
        <Route path="/session/:pda/certificate" element={<CertificatePage />} />
      </Route>
    </Routes>
  );
}
