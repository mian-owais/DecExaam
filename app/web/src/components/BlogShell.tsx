import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import "../pages/Login.css";

/**
 * Shared chrome for the public blog (BlogIndex.tsx, BlogPostDetail.tsx) --
 * the same landing-nav header used by Pricing.tsx/Guide.tsx, so the blog
 * looks consistent with the rest of the public site regardless of
 * whether the visitor has a role picked (unlike the app's regular
 * sidebar/topbar Layout, or PublicLayout's own bespoke minimal header,
 * neither of which this page needs).
 *
 * The nav sits in its own `.landing` div rather than wrapping `children`
 * too: `.landing-nav`'s colors resolve from custom properties (--l-dark,
 * --l-accent, ...) that only exist inside `.landing`'s own rule, but
 * `.landing` also sets `.landing a { color: inherit }`, which would
 * recolor every link in the post grid/markdown body if it wrapped the
 * blog content as well. `<main className="app">` reproduces the
 * max-width/padding that PublicLayout/Layout normally provide around
 * `.card` content, which this page no longer gets now that it's a
 * standalone route outside both.
 */
export default function BlogShell({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="landing">
        <nav className="landing-nav">
          <div className="landing-nav-inner">
            <Link to="/login" className="landing-logo" style={{ textDecoration: "none" }}>
              <span className="landing-logo-mark">D</span>DecExam
            </Link>
            <Link to="/login" className="landing-btn-outline landing-btn-sm">
              Back to home
            </Link>
          </div>
        </nav>
      </div>
      <main className="app">{children}</main>
    </>
  );
}
