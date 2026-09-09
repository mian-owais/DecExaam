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
 * `children` sits INSIDE the same `.landing` div as the nav, not as a
 * sibling after it -- `.landing` isn't just a color-token scope, it also
 * sets `min-height: 100vh` and a `background`, meant to size the whole
 * page. Splitting it off to wrap only the nav left that 100vh-tall,
 * blog-colored background sitting empty above `.app`'s own separate box,
 * which is exactly the large gap this was fixing. `.landing a { color:
 * inherit }` doesn't fight the blog's own link colors either way:
 * `.blog-index-card` already sets `color: inherit` itself, and
 * `.blog-body-content a` sets an explicit color with higher specificity
 * (two classes vs. `.landing a`'s one class + element), so it still wins.
 * `<main className="app">` reproduces the max-width/padding that
 * PublicLayout/Layout normally provide around `.card` content, which
 * this page no longer gets now that it's a standalone route outside both.
 */
export default function BlogShell({ children }: { children: ReactNode }) {
  return (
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
      <main className="app">{children}</main>
    </div>
  );
}
