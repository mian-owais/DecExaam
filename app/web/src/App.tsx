import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { useWallet } from "./evm/walletContext";
import WalletConnectButton from "./components/WalletConnectButton";
import RouteFallback from "./components/RouteFallback";
import { useRole } from "./role";
import { useStudentAuth } from "./studentAuth";
import { CreatorAuthProvider, useCreatorAuth } from "./creatorAuth";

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
// The app shell -- the wallet provider plus the two layouts -- as one lazy
// chunk. Lazy for the same reason the pages are: the wallet stack is the
// single biggest dependency in the app, and the two routes that sit
// outside it (/login, /guide) are exactly the ones a first-time visitor
// lands on. Routed through one barrel module so all three arrive in a
// single request; see chainShell.ts.
const chainShell = () => import("./chainShell");
const ChainProviders = lazy(() => chainShell().then((m) => ({ default: m.ChainProviders })));
const Layout = lazy(() => chainShell().then((m) => ({ default: m.Layout })));
const PublicLayout = lazy(() => chainShell().then((m) => ({ default: m.PublicLayout })));

const Home = lazy(() => import("./pages/Home"));
const Login = lazy(() => import("./pages/Login"));
const Guide = lazy(() => import("./pages/Guide"));
const Pricing = lazy(() => import("./pages/Pricing"));
const CreatorLogin = lazy(() => import("./pages/CreatorLogin"));
const CreatorDashboard = lazy(() => import("./pages/CreatorDashboard"));
const CreatorRegister = lazy(() => import("./pages/CreatorRegister"));
const TakerLogin = lazy(() => import("./pages/TakerLogin"));
const CreateSession = lazy(() => import("./pages/CreateSession"));
const SessionDashboard = lazy(() => import("./pages/SessionDashboard"));
const RegisterStudents = lazy(() => import("./pages/RegisterStudents"));
const ExamCodeSlipsPage = lazy(() => import("./pages/ExamCodeSlipsPage"));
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
const AdminDashboard = lazy(() => import("./pages/AdminDashboard"));
const AdminUsers = lazy(() => import("./pages/AdminUsers"));
const AdminCreators = lazy(() => import("./pages/AdminCreators"));
const AdminCreatorDetail = lazy(() => import("./pages/AdminCreatorDetail"));
const AdminBlogList = lazy(() => import("./pages/AdminBlogList"));
const EditorMyPosts = lazy(() => import("./pages/EditorMyPosts"));
const BlogPostForm = lazy(() => import("./pages/BlogPostForm"));
const BlogIndex = lazy(() => import("./pages/BlogIndex"));
const BlogPostDetail = lazy(() => import("./pages/BlogPostDetail"));
const AuthCallback = lazy(() => import("./pages/AuthCallback"));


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
 * Layered ONLY around /create -- narrower than RequireCreator above,
 * which stays untouched everywhere else. /dashboard/creator, /session/:pda
 * and its sub-routes remain reachable regardless of approval status: an
 * admin removing a creator blocks NEW tests only, never management of
 * ones that already exist (see the creators table's doc comment in
 * db/schema.ts). Checking status may need a wallet signature the first
 * time (useCreatorAuth's checkStatus lazily calls useEnsureTeacherSession)
 * -- landing on /create is itself the explicit action that justifies
 * asking, the same way TeacherRegistrationRequests.tsx already
 * establishes that session on its own mount rather than waiting for a
 * specific button click.
 */
function RequireApprovedCreator({ children }: { children: ReactNode }) {
  const { address, connecting } = useWallet();
  const { status, checking, error, checkStatus } = useCreatorAuth();

  // Gated on address, not just status/checking: checkStatus() ->
  // ensureTeacherSession() throws synchronously ("connect a wallet
  // first") when no wallet is connected yet, which used to fire on
  // every mount/re-render regardless -- since checkStatus is a fresh
  // closure every CreatorAuthProvider render, that turned into a tight
  // retry loop that never left status===null, so the render below (see
  // its own comment) spun on RouteFallback forever with no wallet-connect
  // prompt ever shown. Also excludes `error`: once one attempt has
  // failed for any reason, wait for the explicit retry on /login/creator
  // (CreatorLogin.tsx's "Continue" button) instead of auto-retrying.
  useEffect(() => {
    if (address && status === null && !checking && !error) checkStatus().catch(() => {});
  }, [address, status, checking, error, checkStatus]);

  // The wallet provider restores the last wallet on load without a
  // prompt. Until that has settled, "no address" means "not known yet",
  // and showing the connect card for a few frames to someone who is about
  // to be connected reads as having been signed out.
  if (!address && connecting) return <RouteFallback />;
  if (!address) {
    return (
      <section className="card">
        <h2>Connect your wallet</h2>
        <p className="hint">Connect the wallet you use to create tests to continue.</p>
        <div className="row wrap" style={{ margin: "14px 0" }}>
          <WalletConnectButton />
        </div>
      </section>
    );
  }
  // `error` must be checked before `status === null` -- a failed
  // checkStatus() (e.g. a declined signature) sets error but leaves
  // status at null forever, since nothing else ever sets it. Checking
  // status first made this branch dead code and rendered RouteFallback
  // forever instead of bouncing to /login/creator, where CreatorLogin.tsx
  // already surfaces the error and offers a retry.
  if (error) return <Navigate to="/login/creator" replace />;
  if (status === null || checking) return <RouteFallback />;
  if (status !== "approved") return <Navigate to="/login/creator" replace />;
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

/**
 * Admin-only pages (user/role management, full blog authority) -- gated
 * on the signed-in STUDENT ACCOUNT's `role` column (Candidate|Editor|
 * Admin, db/schema.ts's `AccountRole`), a completely different axis from
 * RequireRole/RequireCreator/RequireTaker above, which all gate on
 * role.tsx's unauthenticated, wallet-only "creator"/"taker" UI
 * preference. An Editor or Admin account may never have picked either of
 * those at all, so these guards check useStudentAuth() instead of
 * useRole(). `loading` is checked first: useStudentAuth() resolves
 * asynchronously (one GET /api/auth/me on mount), and without this a
 * genuine admin would flash-redirect away before that request had a
 * chance to come back. As with every guard on this page, this is a UI
 * convenience only -- the real boundary is api/auth/[action].ts and
 * api/blog/[action].ts re-checking the role fresh from Postgres on every
 * request.
 *
 * Redirect target is `/login`, not `/student/login`, even though the
 * latter is where an Editor/Admin actually signs in -- confirmed by
 * testing, not just reading the route table: `/student/login` is itself
 * nested behind RequireRole+RequireTaker above, both of which fail for a
 * cold visitor with no wallet-role chosen at all (role.tsx's role is
 * null), so `Navigate to="/student/login"` here would immediately bounce
 * a second time, off THAT guard, landing on the marketing page anyway --
 * just one silent redirect later. `/login` is the one destination every
 * other "not authenticated for this axis" guard in this file already
 * uses (see RequireRole above), and it is unconditionally reachable.
 *
 * A signed-in student who is simply the wrong role (a Candidate hitting
 * /admin) is sent to `/` instead, mirroring RequireCreator/RequireTaker's
 * own split above: there, RequireRole has already ruled out "no role at
 * all" before RequireCreator/RequireTaker ever run, so their `/` redirect
 * only ever fires for "some role, just not this one" -- it lands an
 * authenticated visitor on their own home page instead of bouncing them
 * out to the marketing site. These two guards have no separate outer
 * wrapper to lean on for that split, so each draws the same line itself:
 * `!student` (never logged in) -> /login; wrong role -> /.
 */
function RequireAdmin({ children }: { children: ReactNode }) {
  const { student, loading } = useStudentAuth();
  if (loading) return <RouteFallback />;
  if (!student) return <Navigate to="/login" replace />;
  if (student.role !== "admin") return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** Same as RequireAdmin, but also lets a signed-in Editor account through -- both may manage blog content. */
function RequireEditorOrAdmin({ children }: { children: ReactNode }) {
  const { student, loading } = useStudentAuth();
  if (loading) return <RouteFallback />;
  if (!student) return <Navigate to="/login" replace />;
  if (student.role !== "editor" && student.role !== "admin") return <Navigate to="/" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
      {/* The routes that need no chain access, and so sit outside
          ChainProviders: the landing page, the guide, pricing, and the
          public blog -- all standalone pages with their own landing-nav
          header (see BlogIndex.tsx/BlogPostDetail.tsx), not the app
          shell's sidebar/topbar or PublicLayout's minimal header. Blog
          used to live inside PublicLayout alongside results/certificates,
          but that meant a signed-in visitor (role already set) fell
          through to the *full* app Layout -- sidebar, wallet topbar and
          all -- for a page that's just static content, and a signed-out
          visitor got PublicLayout's own bespoke header instead of the
          landing-nav every other public page uses. Moving it here makes
          its header identical to Pricing/Guide's regardless of role. */}
      <Route path="/login" element={<Login />} />
      <Route path="/guide" element={<Guide />} />
      <Route path="/pricing" element={<Pricing />} />
      <Route path="/blog" element={<BlogIndex />} />
      <Route path="/blog/:slug" element={<BlogPostDetail />} />
      {/* OpenRouter's OAuth popup lands here. Must stay in this group:
          inside RequireRole a role-less visitor would be bounced to
          /login and the ?code= param lost. It needs no wallet either, so
          keeping it outside ChainProviders keeps ethers out of
          the chunk. vercel.json's SPA rewrite already serves the path. */}
      {/* The nonce is a path segment because OpenRouter appends "?code="
          to whatever callback URL it is given -- a query of our own would
          be mangled into it. Both forms are registered so a flow that was
          already in flight during a deploy still lands somewhere real
          instead of an empty <Routes>. */}
      <Route path="/auth/callback/:nonce" element={<AuthCallback />} />
      <Route path="/auth/callback" element={<AuthCallback />} />

      <Route element={<ChainProviders />}>
      <Route
        element={
          <CreatorAuthProvider>
            <RequireRole>
              <Layout />
            </RequireRole>
          </CreatorAuthProvider>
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
              <RequireApprovedCreator>
                <CreateSession />
              </RequireApprovedCreator>
            </RequireCreator>
          }
        />
        <Route
          path="/register/creator"
          element={
            <RequireCreator>
              <CreatorRegister />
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
          path="/session/:pda/slips"
          element={
            <RequireCreator>
              <ExamCodeSlipsPage />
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

      {/* Admin/Editor account-role pages -- a sibling to the RequireRole
          block above, not nested inside it: an Editor/Admin is a student
          account property, and requiring a wallet-role pick first (as
          RequireRole does) would needlessly gate pages that never touch
          the wallet-role split at all. Layout itself still needs to stay
          inside ChainProviders -- it unconditionally calls
          useValidatorHealth(), which calls useConnection() and throws
          without a ConnectionProvider ancestor -- so this can't be lifted
          all the way out to sit beside /login and /guide. Still wrapped in
          CreatorAuthProvider, same as the block above: Layout's topbar
          calls useCreatorAuth() unconditionally for its tier button, and
          showCreatorChrome is always false for this route group anyway
          (isContentRole), so this is purely to give that hook a provider
          to read from -- it stays as inert here as everywhere else until
          an actual creator page calls checkStatus(). */}
      <Route
        element={
          <CreatorAuthProvider>
            <Layout />
          </CreatorAuthProvider>
        }
      >
        <Route
          path="/admin"
          element={
            <RequireAdmin>
              <AdminDashboard />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/users"
          element={
            <RequireAdmin>
              <AdminUsers />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/creators"
          element={
            <RequireAdmin>
              <AdminCreators />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/creators/:creatorId"
          element={
            <RequireAdmin>
              <AdminCreatorDetail />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/blog"
          element={
            <RequireAdmin>
              <AdminBlogList />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/blog/new"
          element={
            <RequireAdmin>
              <BlogPostForm />
            </RequireAdmin>
          }
        />
        <Route
          path="/admin/blog/:id/edit"
          element={
            <RequireAdmin>
              <BlogPostForm />
            </RequireAdmin>
          }
        />
        <Route
          path="/editor"
          element={
            <RequireEditorOrAdmin>
              <EditorMyPosts />
            </RequireEditorOrAdmin>
          }
        />
        <Route
          path="/editor/blog/new"
          element={
            <RequireEditorOrAdmin>
              <BlogPostForm />
            </RequireEditorOrAdmin>
          }
        />
        <Route
          path="/editor/blog/:id/edit"
          element={
            <RequireEditorOrAdmin>
              <BlogPostForm />
            </RequireEditorOrAdmin>
          }
        />
      </Route>

      {/* Results and certificates are independently verifiable by anyone
          with the link -- no role, no sidebar, see PublicLayout.tsx. They
          still read account data, so they stay inside ChainProviders.
          The blog index/post pages moved out to the top-level route group
          above -- they need no chain data, and get their own landing-nav
          header there instead of this shell's.

          Wrapped in CreatorAuthProvider for the same reason the
          admin/editor block above is: PublicLayout itself renders
          <Layout/> instead of its own minimal shell whenever a role is
          already set (see its own doc comment), and Layout's topbar
          calls useCreatorAuth() unconditionally. Without this, a
          test-taker -- who by definition already has role="taker" set,
          simply by having taken the exam -- crashes with "useCreatorAuth
          must be used within a CreatorAuthProvider" the moment they open
          their own results or certificate, since those are exactly the
          pages a role-holding visitor is redirected into Layout on. */}
      <Route
        element={
          <CreatorAuthProvider>
            <PublicLayout />
          </CreatorAuthProvider>
        }
      >
        <Route path="/session/:pda/results" element={<ResultsPage />} />
        <Route path="/session/:pda/certificate" element={<CertificatePage />} />
        {/* Same component, no :pda -- CertificatePage treats a missing
            session as "no specific certificate in mind yet" rather than
            an error, and renders only its always-available "Verify a
            certificate" panel (upload, photo, or camera scan). This is
            the reachable-without-a-link entry point into that panel. */}
        <Route path="/verify" element={<CertificatePage />} />
      </Route>
      </Route>
      </Routes>
    </Suspense>
  );
}
