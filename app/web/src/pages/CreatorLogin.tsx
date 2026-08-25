import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { loadRecentSession } from "../recentSession";

function shorten(base58: string): string {
  return `${base58.slice(0, 4)}...${base58.slice(-4)}`;
}

export default function CreatorLogin() {
  const navigate = useNavigate();
  const { publicKey } = useWallet();
  const recent = loadRecentSession();
  const [pdaInput, setPdaInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  const openSession = () => {
    try {
      const pda = new PublicKey(pdaInput.trim());
      setError(null);
      navigate(`/session/${pda.toBase58()}`);
    } catch {
      setError("that doesn't look like a valid session pubkey");
    }
  };

  return (
    <section className="card">
      <h2>Welcome back</h2>
      {!publicKey && (
        <>
          <p className="hint">Connect the same wallet you used to create your session(s).</p>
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
        <button onClick={() => navigate("/dashboard/creator")} style={{ marginBottom: 14 }}>
          View your sessions
        </button>
      )}

      <h3 style={{ fontSize: "0.85rem", marginBottom: 6 }}>Open a session by pubkey</h3>
      <div className="row wrap">
        <input
          value={pdaInput}
          onChange={(e) => setPdaInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && openSession()}
          placeholder="session pubkey"
        />
        <button onClick={openSession}>Open</button>
      </div>
      {error && <p className="hint error">{error}</p>}
      {recent && (
        <p className="hint">
          Last session: <Link className="mono" to={`/session/${recent}`}>{shorten(recent)}</Link>
        </p>
      )}
    </section>
  );
}
