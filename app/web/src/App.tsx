import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import RouteFallback from "./components/RouteFallback";
import { useRole } from "./role";

/**
 * Every page is a separate chunk. Before this, all 19 routes plus their
 * transitive dependencies were in one 1.5 MB entry bundle, so a visitor
 * landing on the marketing page downloaded the exam-taking UI, the
 * certificate renderer, and ~400 KB of charting library before anything
 * rendered. Pages are also the natural split boundary here -- the router
 * already mounts exactly one at a time, and none of them are so small
 * that the extra request costs more than the bytes it saves.
 *
 * Layout/PublicLayout stay eager on purpose: they wrap every lazy route
 * below, so splitting them would only add a second waterfall step in
 * front of a chunk that is needed on literally every page.
 */
// The app shell -- Solana providers plus the two layouts -- as one lazy
// chunk. Lazy for the same reason the pages are: the wallet stack is the
// single biggest dependency in the app, and the two routes that sit
// outside it (/login, /guide) are exactly the ones a first-time visitor
// lands on. Routed through one barrel module so all three arrive in a
// single request; see chainShell.ts.
const chainShell = () => import("./chainShell");
const SolanaProviders = lazy(() => chainShell().then((m) => ({ default: m.SolanaProviders })));
const Layout = lazy(() => chainShell().then((m) => ({ default: m.Layout })));
const PublicLayout = lazy(() => chainShell().then((m) => ({ default: m.PublicLayout })));

const Home = lazy(() => import("./pages/Home"));
const Login = lazy(() => import("./pages/Login"));
const Guide = lazy(() => import("./pages/Guide"));
const CreatorLogin = lazy(() => import("./pages/CreatorLogin"));
const CreatorDashboard = lazy(() => import("./pages/CreatorDashboard"));
const TakerLogin = lazy(() => import("./pages/TakerLogin"));
const CreateSession = lazy(() => import("./pages/CreateSession"));
const SessionDashboard = lazy(() => import("./pages/SessionDashboard"));
const RegisterStudents = lazy(() => import("./pages/RegisterStudents"));
const JoinSession = lazy(() => import("./pages/JoinSession"));
const TakeTest = lazy(() => import("./pages/TakeTest"));
const ResultsPage = lazy(() => import("./pages/ResultsPage"));
const CertificatePage = lazy(() => import("./pages/CertificatePage"));
const AuditLog = lazy(() => import("./pages/AuditLog"));
const StudentRegister = lazy(() => import("./pages/StudentRegister"));
const StudentLogin = lazy(() => import("./pages/StudentLogin"));
const StudentDashboard = lazy(() => import("./pages/StudentDashboard"));
const TestJoinConfirm = lazy(() => import("./pages/TestJoinConfirm"));
const TeacherRegistrationRequests = lazy(() => import("./pages/TeacherRegistrationRequests"));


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
    <Suspense fallback={<RouteFallback />}>
      <Routes>
      {/* The only two routes that need no chain access, and so sit
          outside SolanaProviders: the landing page and the guide. */}
      <Route path="/login" element={<Login />} />
      <Route path="/guide" element={<Guide />} />

      <Route element={<SolanaProviders />}>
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
          with the link -- no role, no sidebar, see PublicLayout.tsx. They
          still read account data, so they stay inside SolanaProviders. */}
      <Route element={<PublicLayout />}>
        <Route path="/session/:pda/results" element={<ResultsPage />} />
        <Route path="/session/:pda/certificate" element={<CertificatePage />} />
      </Route>
      </Route>
      </Routes>
    </Suspense>
  );
}
