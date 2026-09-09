import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { LogProvider } from "./log";
import { RoleProvider } from "./role";
import { StudentAuthProvider } from "./studentAuth";
import ToastStack from "./components/ToastStack";
import ErrorBoundary from "./components/ErrorBoundary";
import { registerServiceWorker } from "./registerServiceWorker";
import "./App.css";

registerServiceWorker();

// The Solana connection/wallet providers deliberately are *not* here --
// they hang off a route instead (see SolanaProviders.tsx), so the routes
// that never touch the chain don't pay to download the wallet stack.
// Everything that remains below is small, synchronous and needed on every
// route: role selection, the activity log, and the student session.
function Root() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <LogProvider>
          <RoleProvider>
            <StudentAuthProvider>
              <App />
            </StudentAuthProvider>
          </RoleProvider>
          <ToastStack />
        </LogProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>
);
