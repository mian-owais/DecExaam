/**
 * Registers public/sw.js at the broadest possible scope ("/"), on purpose
 * -- a narrower registration scoped to just the exam-taking route isn't
 * achievable here. Service-worker `scope` is a URL-*prefix* match, and
 * the exam route (`/session/:pda/take`) shares that prefix with every
 * sibling page under the same exam (`/session/:pda`, `/session/:pda/
 * register`, `/audit`, `/results`, `/certificate`) -- there is no prefix
 * that captures "any exam's /take page" without also capturing all of
 * that exam's other pages. Registration is also sticky: once registered,
 * it controls every future navigation in-scope on every future visit,
 * regardless of which page happened to trigger the registration call.
 *
 * So this registers broadly, and sw.js's own fetch handler is what
 * actually confines behavior to the exam-take page and a small set of
 * content-addressed, safe-from-anywhere asset requests -- registration
 * breadth and behavioral scope are deliberately two different things.
 */
export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Offline exam support degrades to "works as long as the tab
      // stays open," same as before this feature existed -- never worth
      // surfacing as an error to a visitor who did nothing wrong.
    });
  });
}
