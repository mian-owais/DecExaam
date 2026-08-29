import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { error: Error | null };

/**
 * Catches render-time crashes so one broken page doesn't take the whole
 * app down with it.
 *
 * Without a boundary anywhere in the tree, React unmounts everything on
 * an uncaught render error and leaves a blank white document -- no
 * message, no navigation, no way back short of the browser's own reload
 * button. That is a bad outcome on any page and a genuinely costly one
 * here: a student mid-exam has no indication whether their submitted
 * answers survived, and no route back to find out.
 *
 * Deliberately still a class component -- `getDerivedStateFromError` and
 * `componentDidCatch` have no hook equivalent; this is the one thing in
 * React with no function-component form.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // No error-reporting service is wired up, so the console is the only
    // place this can go. Logged rather than swallowed: the fallback below
    // deliberately shows the user a short message instead of a stack, so
    // without this the trace would be lost entirely.
    console.error("Unhandled render error:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="crash" role="alert">
        <div className="crash-card">
          <h2>Something went wrong on this page</h2>
          <p className="hint">
            The rest of DecExam is unaffected, and nothing already written to the chain is lost -- every submitted
            answer, approval and certificate lives on-chain, not in this page.
          </p>
          {/* The message, not the stack: a stack trace tells a student
              nothing and looks alarming, while the message is
              occasionally actionable ("failed to fetch"). The full trace
              is in the console for whoever is debugging. */}
          <p className="crash-detail">{error.message}</p>
          <div className="crash-actions">
            <button type="button" className="btn-primary" onClick={() => this.setState({ error: null })}>
              Try again
            </button>
            {/* A full reload rather than a router navigation: whatever
                state produced the crash is still in memory, and going
                home without clearing it tends to reproduce it. */}
            <button type="button" className="btn-secondary" onClick={() => (window.location.href = "/")}>
              Back to home
            </button>
          </div>
        </div>
      </div>
    );
  }
}
