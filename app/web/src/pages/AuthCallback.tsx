import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  AUTH_MESSAGE_SOURCE,
  exchangeCodeForKey,
  takePendingAuth,
  type AuthMessage,
} from "../ai/pkce";
import { setPreferredProvider, setProviderKey } from "../aiSettings";
import { describeError } from "../errors";

/**
 * Where OpenRouter's OAuth flow lands. Usually a popup that closes
 * itself a moment later; the creator only sees this page if something
 * went wrong, or if their browser blocked the popup and they chose to
 * continue in the tab instead.
 *
 * Registered in App.tsx's chain-free route group, deliberately outside
 * SolanaProviders: this must render instantly with no wallet, and
 * nothing here imports from solana.ts (which would pull Anchor and
 * web3.js into the chunk -- see errors.ts).
 */
export default function AuthCallback() {
  const [params] = useSearchParams();
  /**
   * From the path, not the query: OpenRouter owns the query string on the
   * way back (it appends "?code="), so anything of ours living there gets
   * mangled. See buildCallbackUrl.
   */
  const { nonce } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  /**
   * React 19's StrictMode double-invokes effects in development, and an
   * authorization code is single-use -- the second exchange would fail
   * and show a phantom error over a connection that actually succeeded.
   */
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;

    const finish = (mode: "popup" | "redirect", returnTo: string, failure?: string) => {
      if (failure) setError(failure);

      if (mode === "popup") {
        const message: AuthMessage = { source: AUTH_MESSAGE_SOURCE, ok: !failure, message: failure };
        try {
          window.opener?.postMessage(message, window.location.origin);
        } catch {
          /* opener gone -- the panel's popup.closed poll picks it up instead */
        }
        // Only close on success. A popup that vanishes after a failure is
        // indistinguishable from one that worked.
        if (!failure) window.close();
        return;
      }

      if (!failure) navigate(returnTo || "/create", { replace: true });
    };

    // Read and clear in one step, before the exchange, so a replayed
    // ?code= can never be exchanged twice.
    const pending = takePendingAuth();
    if (!pending) {
      setError("this sign-in link has expired -- start again from the question panel");
      return;
    }

    const code = params.get("code");

    if (nonce !== pending.nonce) {
      finish(
        pending.mode,
        pending.returnTo,
        "this sign-in didn't match the one that was started -- click Connect again to retry"
      );
      return;
    }
    if (!code) {
      finish(pending.mode, pending.returnTo, "sign-in was cancelled");
      return;
    }

    exchangeCodeForKey(code, pending.verifier)
      .then((key) => {
        setProviderKey("openrouter", key);
        setPreferredProvider("openrouter");
        finish(pending.mode, pending.returnTo);
      })
      .catch((err) => finish(pending.mode, pending.returnTo, describeError(err)));
  }, [params, nonce, navigate]);

  return (
    <main className="auth-callback">
      {error ? (
        <div className="reg-card">
          <h1>Couldn't connect to OpenRouter</h1>
          <p className="hint">{error}</p>
          <button type="button" onClick={() => window.close()}>
            Close
          </button>
        </div>
      ) : (
        <p className="hint">Connecting to OpenRouter...</p>
      )}
    </main>
  );
}
