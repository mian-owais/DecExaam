import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { loadRecentSession } from "../recentSession";
import { useRole } from "../role";
import { useCreatorAuth } from "../creatorAuth";
import { describeError } from "../errors";
import AuthShell from "../components/AuthShell";
import InfoTooltip from "../components/InfoTooltip";

function shorten(base58: string): string {
  return `${base58.slice(0, 4)}...${base58.slice(-4)}`;
}

export default function CreatorLogin() {
  const navigate = useNavigate();
  const { publicKey } = useWallet();
  const { setRole } = useRole();
  const { status, rejectionReason, checking, checkStatus } = useCreatorAuth();
  const recent = loadRecentSession();
  const [pdaInput, setPdaInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  const handleContinue = async () => {
    setError(null);
    try {
      const result = await checkStatus();
      if (result === "approved") navigate("/");
      // Any other status (none/pending/rejected/removed) is rendered
      // inline below instead of navigating away -- this page is where
      // that messaging lives.
    } catch (err) {
      setError(describeError(err));
    }
  };

  const openSession = () => {
    try {
      const pda = new PublicKey(pdaInput.trim());
      setError(null);
      navigate(`/session/${pda.toBase58()}`);
    } catch {
      setError("that doesn't look like a valid test pubkey");
    }
  };

  return (
    <AuthShell
      eyebrow="Test Creator"
      tagline="Author, schedule, and finalize tamper-evident exams -- every step recorded on-chain and independently verifiable."
      stats={[
        { value: "Commit-reveal", label: "answer key, hashed before the exam opens" },
        { value: "Multi-sig", label: "threshold approvals to unlock and reveal" },
        { value: "On-chain", label: "audit trail anyone can verify" },
      ]}
    >
      <h2>Welcome back</h2>
      {/* Admin/Editor accounts (studentAuth.tsx) are email+password, not
          wallet-based -- no reason to make them connect a wallet at all,
          so this is shown immediately, independent of publicKey below.
          A plain <Link> here would break: /student/login is nested
          behind RequireTaker (App.tsx), which checks role.tsx's
          wallet-role, not the URL alone -- landing there with role still
          "creator"/null bounces straight back to "/". setRole("taker")
          first is what goLogin("taker") on the landing page already
          does for the exact same reason. */}
      <p className="hint" style={{ marginBottom: 14 }}>
        Admin or Editor?{" "}
        <button
          type="button"
          style={{ background: "none", border: "none", padding: 0, font: "inherit", color: "var(--accent-2)", textDecoration: "underline", cursor: "pointer" }}
          onClick={() => {
            setRole("taker");
            navigate("/student/login");
          }}
        >
          Log in here
        </button>{" "}
        instead -- no wallet needed.
      </p>
      {!publicKey && (
        <>
          <p className="hint">
            Connect the same wallet you used to create your test(s).{" "}
            <InfoTooltip label="Wallet authentication securely verifies your blockchain identity -- Phantom, Solflare, Backpack, and other Solana wallets all work. No blockchain knowledge needed to use it." />
          </p>
          <div className="row wrap" style={{ margin: "14px 0" }}>
            <WalletMultiButton />
          </div>
        </>
      )}
      {publicKey && (
        <p className="hint">
          Connected as <code>{publicKey.toBase58()}</code> -- see the wallet status in the top bar.
        </p>
      )}
      {publicKey && (
        <div className="row wrap" style={{ marginBottom: 14 }}>
          <button onClick={handleContinue} disabled={checking}>
            {checking ? "Checking..." : "Continue"}
          </button>
          <button type="button" onClick={() => navigate("/dashboard/creator")}>
            View your tests
          </button>
        </div>
      )}
      {error && <p className="hint error">{error}</p>}

      {/* Creator-approval status, shown once "Continue" has actually
          checked it -- "approved" never reaches here, it navigates away
          instead. Not gating /dashboard/creator above: viewing tests
          already created with this wallet needs no approval at all, see
          RequireApprovedCreator's own doc comment in App.tsx. */}
      {status === "none" && (
        <p className="hint">
          This wallet hasn't registered as a test creator yet.{" "}
          <Link to="/register/creator">Register now</Link> -- an Admin reviews every request.
        </p>
      )}
      {status === "pending" && (
        <p className="hint">Your creator registration is awaiting Admin approval. Check back soon.</p>
      )}
      {(status === "rejected" || status === "removed") && (
        <p className="hint error">
          {status === "rejected" ? "Your creator registration was not approved." : "Your creator access was removed."}
          {rejectionReason ? ` Reason: ${rejectionReason}` : ""} <Link to="/register/creator">Register again</Link>.
        </p>
      )}

      <h3 style={{ fontSize: "0.85rem", marginBottom: 6 }}>Open a test by pubkey</h3>
      <div className="row wrap">
        <input
          value={pdaInput}
          onChange={(e) => setPdaInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && openSession()}
          placeholder="test pubkey"
        />
        <button onClick={openSession}>Open</button>
      </div>
      {error && <p className="hint error">{error}</p>}
      {recent && (
        <p className="hint">
          Last test: <Link className="mono" to={`/session/${recent}`}>{shorten(recent)}</Link>
        </p>
      )}
    </AuthShell>
  );
}
