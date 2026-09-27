import { Suspense, useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import Icon from "./components/Icon";
import ErrorBoundary from "./components/ErrorBoundary";
import RouteFallback from "./components/RouteFallback";
import WalletControl from "./components/WalletControl";
import DevnetFaucetButton from "./components/DevnetFaucetButton";
import NotificationBell from "./components/NotificationBell";
import { useValidatorHealth } from "./hooks";
import { useLog } from "./log";
import { loadRecentSession } from "./recentSession";
import { useRole } from "./role";
import { useStudentAuth } from "./studentAuth";
import { useAutoRefresh } from "./useAutoRefresh";
import RoleBadge from "./components/RoleBadge";
import { useCreatorAuth } from "./creatorAuth";

function SidebarLink({
  to,
  icon,
  children,
  onNavigate,
  end = false,
}: {
  to: string;
  icon: Parameters<typeof Icon>[0]["name"];
  children: string;
  onNavigate: () => void;
  end?: boolean;
}) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => `sidebar-link ${isActive ? "active" : ""}`} onClick={onNavigate}>
      <Icon name={icon} size={17} />
      {children}
    </NavLink>
  );
}

// Routes students use directly -- self-registration and test-taking never
// need a wallet (see studentIdentity.ts), and results/certificates are
// pure read-only regardless of who's looking. Showing a "connect wallet"
// button here would only confuse a student who was told they don't need
// one.
const NO_WALLET_ROUTE = /\/(join|take|results|certificate)(\/|$|\?)/;

// The exam itself. A candidate mid-test isn't reading a connection pill,
// and its poll would otherwise compete with the exam's own for the
// fallback endpoint's request budget during a failover.
const EXAM_ROUTE = /\/take(\/|$|\?)/;

export default function Layout() {
  useAutoRefresh();
  const { entries, toasts } = useLog();
  const { pda } = useParams();
  const { pathname } = useLocation();
  const healthy = useValidatorHealth(!EXAM_ROUTE.test(pathname));
  const { role, setRole } = useRole();
  const { student, logout: studentLogout } = useStudentAuth();
  const { status: creatorStatus, tier } = useCreatorAuth();
  const navigate = useNavigate();
  const currentSession = pda ?? loadRecentSession();
  const [navOpen, setNavOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const closeNav = () => setNavOpen(false);
  const showWallet = !NO_WALLET_ROUTE.test(pathname);
  const isCreator = role === "creator";
  // An Editor/Admin is a student-account property (studentAuth.tsx),
  // entirely orthogonal to role.tsx's creator/taker wallet pick -- see
  // the doc comment below on the "Additive, not exclusive" section. That
  // independence is exactly the bug for this pair of roles specifically:
  // neither is here to create or take a test, so every creator/taker nav
  // item (General group's split below, and the whole "Test" group) is
  // irrelevant clutter for them regardless of whatever role.tsx happens
  // to hold, including "creator" if they'd previously used that wallet
  // for real test-creator work under a different hat.
  const isContentRole = student?.role === "editor" || student?.role === "admin";
  const showCreatorChrome = isCreator && !isContentRole;

  // Available to both roles, unlike the rest of the topbar -- clears the
  // stored role and sends whoever's looking (creator or taker) back to
  // the login/role picker.
  const logout = async () => {
    // Two independent sessions live in this browser at once: the
    // wallet-role pick (creator/taker, role.tsx) and, separately, an
    // email+password student account (studentAuth.tsx) whose role can be
    // editor/admin. Clearing only the former left an admin/editor signed
    // in indefinitely after clicking what read as a full "Logout" --
    // reconnecting any wallet afterward still showed their Blog/Admin
    // sidebar sections, since student.role never actually changed.
    if (student) await studentLogout();
    setRole(null);
    closeNav();
    navigate("/login");
  };

  // Auto-open the log drawer the first time an error actually surfaces as a
  // toast, so failures aren't silently missed behind a closed panel. Keyed
  // off `toasts` rather than `entries` deliberately: a log() call made with
  // `{ silent: true }` (e.g. routine test-taking confirmations) still
  // writes to `entries` for history, but produces no toast -- and
  // shouldn't pop this drawer open either.
  useEffect(() => {
    if (toasts.some((t) => t.tone === "error")) setLogOpen(true);
  }, [toasts]);

  // Test creator and test taker see disjoint sets of session actions:
  // create/dashboard/register-students are creator-only (hidden here,
  // blocked outright by RequireCreator in App.tsx); take-test is taker-only,
  // the same way in reverse (hidden here, blocked by RequireTaker).
  // Results/certificate are the one thing both roles want to see, so those
  // stay shared. Teachers can still register students directly (Register
  // students); a student account is the self-service alternative, letting
  // a student request to join a test themselves instead of the teacher
  // pasting their details in.
  //
  // An Editor/Admin sees NEITHER split (isContentRole guards every branch
  // below, General group and the whole Test group alike) -- they're not
  // here to create or take a test, so those links are just clutter, not
  // a third role that needs its own variant of them.
  const nav = (
    <nav className="sidebar-nav">
      <div className="sidebar-group-label">General</div>
      <SidebarLink to="/" icon="home" end onNavigate={closeNav}>
        Home
      </SidebarLink>
      {/* The "Test" group below carries the session-scoped Certificate
          link, but it only renders once there's a session in mind (and
          never for an editor/admin) -- so a user with no session yet had
          no Certificate entry at all. This stands in for it in exactly
          those cases (the complement of that group's own condition), so
          there is always exactly one, never two. /verify is the same
          page without a :pda: CertificatePage's upload/photo/camera
          verify panel needs no session. */}
      {(isContentRole || !currentSession) && (
        <SidebarLink to="/verify" icon="award" onNavigate={closeNav}>
          Certificate
        </SidebarLink>
      )}
      {!isContentRole && isCreator && (
        <SidebarLink to="/create" icon="plus" onNavigate={closeNav}>
          Create test
        </SidebarLink>
      )}
      {!isContentRole && isCreator && (
        <SidebarLink to="/dashboard/creator" icon="grid" onNavigate={closeNav}>
          Your tests
        </SidebarLink>
      )}
      {!isContentRole && !isCreator && (
        <SidebarLink to="/join" icon="users" onNavigate={closeNav}>
          Join a test
        </SidebarLink>
      )}
      {!isContentRole && !isCreator && (
        <SidebarLink to="/student/dashboard" icon="layers" onNavigate={closeNav}>
          Student account
        </SidebarLink>
      )}
      {/* Editor/Admin-only in this sidebar -- the blog itself is still
          public at /blog (reachable from the landing page's own nav for a
          signed-out visitor), this is just the in-app shortcut, reserved
          for the two roles that actually manage its content. */}
      {(student?.role === "editor" || student?.role === "admin") && (
        <SidebarLink to="/blog" icon="file" onNavigate={closeNav}>
          Blog
        </SidebarLink>
      )}

      {/* Additive, not exclusive with the creator/taker split above: an
          Editor or Admin is a property of the signed-in STUDENT ACCOUNT
          (studentAuth.tsx), a completely different axis from role.tsx's
          wallet-role preference -- a student who is also an Editor sees
          this section regardless of whichever of "creator"/"taker" they
          currently have picked. */}
      {student?.role === "editor" && (
        <>
          <div className="sidebar-group-label">Content</div>
          <SidebarLink to="/editor" icon="edit" onNavigate={closeNav}>
            My posts
          </SidebarLink>
        </>
      )}
      {student?.role === "admin" && (
        <>
          <div className="sidebar-group-label">Admin</div>
          <SidebarLink to="/admin" icon="shield" end onNavigate={closeNav}>
            Dashboard
          </SidebarLink>
          <SidebarLink to="/admin/users" icon="users" onNavigate={closeNav}>
            Manage users
          </SidebarLink>
          <SidebarLink to="/admin/creators" icon="wallet" onNavigate={closeNav}>
            Manage creators
          </SidebarLink>
          <SidebarLink to="/admin/blog" icon="edit" onNavigate={closeNav}>
            Manage blog
          </SidebarLink>
        </>
      )}

      {!isContentRole && currentSession && (
        <>
          <div className="sidebar-group-label">Test</div>
          {isCreator && (
            <>
              <SidebarLink to={`/session/${currentSession}`} icon="grid" end onNavigate={closeNav}>
                Dashboard
              </SidebarLink>
              <SidebarLink to={`/session/${currentSession}/register`} icon="users" onNavigate={closeNav}>
                Register students
              </SidebarLink>
              <SidebarLink to={`/session/${currentSession}/requests`} icon="layers" onNavigate={closeNav}>
                Registration requests
              </SidebarLink>
            </>
          )}
          {!isCreator && (
            <SidebarLink to={`/session/${currentSession}/take`} icon="edit" onNavigate={closeNav}>
              Take test
            </SidebarLink>
          )}
          <SidebarLink to={`/session/${currentSession}/results`} icon="bar" onNavigate={closeNav}>
            Results
          </SidebarLink>
          <SidebarLink to={`/session/${currentSession}/certificate`} icon="award" onNavigate={closeNav}>
            Certificate
          </SidebarLink>
        </>
      )}
    </nav>
  );

  return (
    <div className="shell">
      <aside className={`sidebar ${navOpen ? "open" : ""}`}>
        <div className="sidebar-brand">
          <img src="/decexam-logo.png" alt="DecExam" className="sidebar-brand-logo" />
          <h1>
            <Link to="/" onClick={closeNav}>
              DecExam
            </Link>
          </h1>
        </div>
        {nav}
        <div className="sidebar-logout">
          <button type="button" onClick={logout} className="sidebar-switch-role">
            <Icon name="logout" size={17} />
            Logout
          </button>
          {/* Which build this browser is actually running. A service
              worker can keep an old one alive indefinitely (see sw.js),
              and without this there is no way to tell a real bug from a
              stale cache except by guessing. */}
          <p className="sidebar-build-id" title="Build identifier">
            build {__BUILD_ID__}
          </p>
        </div>
      </aside>
      <div className={`sidebar-backdrop ${navOpen ? "open" : ""}`} onClick={closeNav} />

      <div className="shell-main">
        {/* Always visible now (not creator-only) -- a taker gets the menu
            button on mobile and the notification bell on any size; a
            creator gets the validator/wallet status row instead. */}
        <div className="topbar">
          {/* Inner wrapper so the bar spans full width (its bottom border
              is a page-wide rule) while its controls line up with the
              content column below -- see .topbar-inner in App.css. */}
          <div className="topbar-inner">
          <button type="button" className="topbar-burger" aria-label="Open menu" onClick={() => setNavOpen(true)}>
            <Icon name="menu" size={18} />
          </button>
          {showCreatorChrome && (
            <div className="topbar-status-row">
              {/* Only once an actual creator page has resolved a real
                  status (RequireApprovedCreator, CreatorLogin.tsx) --
                  CreatorAuthProvider is deliberately never auto-fetched on
                  mount (see its own doc comment), so this stays blank
                  rather than showing a misleading "Free" default before
                  that's happened. Click target, not a live indicator, so
                  it's a <button>, not the validator pill's <span>. */}
              {creatorStatus === "approved" && (
                <button
                  type="button"
                  className="plan-badge"
                  onClick={() => navigate("/pricing")}
                  title="View plans"
                  aria-label={`${tier === "free" ? "Free" : "Extended"} plan -- view plans`}
                >
                  <Icon name="award" size={14} />
                  <span className="plan-badge-label">{tier === "free" ? "Free" : "Extended"} Plan</span>
                </button>
              )}
              {showWallet && (
                <div className="wallet-cluster">
                  <WalletControl />
                  <DevnetFaucetButton />
                </div>
              )}
              {/* The label is dropped on narrow screens (see
                  .validator-status-label in App.css) -- the dot already
                  says what the state is, and the title tooltip still
                  explains it on hover regardless of width. A plain
                  `title`, not InfoTooltip: that component's own trigger
                  button loses its 16px sizing to this app's global
                  `button[type="button"]` rule (higher specificity than a
                  single class), which is fine tucked inside a padded
                  form field but reads as a stray pill in a dense, compact
                  status chip like this one. */}
              <span
                className={`validator-status ${healthy ? "ok" : healthy === null ? "checking" : "bad"}`}
                role="status"
                aria-label={healthy === null ? "Checking validator connection" : healthy ? "Validator connected" : "Validator unreachable"}
                title={
                  healthy === null
                    ? "Checking the connection to the Solana RPC endpoint this app talks to..."
                    : healthy
                      ? "This app has a healthy connection to its configured Solana RPC endpoint."
                      : "Couldn't reach the configured Solana RPC endpoint -- some actions may fail until it's back."
                }
              >
                <span className="validator-status-dot" aria-hidden="true" />
                <span className="validator-status-label" aria-hidden="true">
                  {healthy === null ? "Checking..." : healthy ? "Validator Connected" : "Validator Unreachable"}
                </span>
              </span>
            </div>
          )}
          {!showCreatorChrome && (
            <div className="topbar-status-row">
              {/* The admin/editor role indicator this feature's UI
                  requirements ask for -- shown here rather than only in
                  the sidebar since the topbar is what's visible on every
                  page, sidebar included or collapsed. */}
              {(student?.role === "editor" || student?.role === "admin") && <RoleBadge role={student.role} />}
              <NotificationBell />
            </div>
          )}
          </div>
        </div>

        {/* Scoped to the content area rather than the whole shell: the
            sidebar, topbar and wallet status are identical on every route,
            so tearing them down and rebuilding them for each lazy chunk
            would make an otherwise instant navigation look like a full
            page load. */}
        <main className="app">
          {/* Keyed by pathname so the boundary resets on navigation. An
              error boundary latches its error state otherwise, which
              would leave the crash screen showing even after the user
              clicked a sidebar link to get away from the broken page --
              the sidebar is right there and visibly stops working. */}
          <ErrorBoundary key={pathname}>
            <Suspense fallback={<RouteFallback />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      <button
        type="button"
        className="log-fab"
        aria-label="Toggle activity log"
        onClick={() => setLogOpen((v) => !v)}
      >
        <Icon name="activity" size={19} />
        {entries.length > 0 && <span className="log-fab-dot" />}
      </button>
      <div className={`log-drawer-backdrop ${logOpen ? "open" : ""}`} onClick={() => setLogOpen(false)} />
      {/* Closed, this sits fully laid out just off-screen (translateX(100%)
          -- the standard slide-in-drawer pattern, not a layout bug: it
          never affects document.scrollWidth since it's position: fixed).
          But without `inert` its "Close activity log" button was still in
          the Tab order while invisible -- a real, separate WCAG 2.4.3 gap
          this surfaced. `inert` (not just aria-hidden alone) removes it
          from both the a11y tree and keyboard focus while closed. */}
      <aside className={`log-drawer ${logOpen ? "open" : ""}`} aria-hidden={!logOpen} inert={!logOpen}>
        <div className="log-drawer-head">
          <h2 style={{ margin: 0 }}>Activity log</h2>
          <button type="button" className="log-drawer-close" aria-label="Close activity log" onClick={() => setLogOpen(false)}>
            <Icon name="x" size={16} />
          </button>
        </div>
        <ul className="log">
          {entries.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
