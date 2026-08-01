import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import WalletCard from "../components/WalletCard";
import Badge from "../components/Badge";
import { TileButton, TileGrid } from "../components/Tile";
import { loadRecentSession } from "../recentSession";

export default function Home() {
  const navigate = useNavigate();
  const [pdaInput, setPdaInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const recent = loadRecentSession();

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
    <>
      <section className="hero">
        <p className="hero-eyebrow">Solana / Anchor</p>
        <h2>Exams, run on-chain.</h2>
        <p>
          Author multi-type tests with a hash-committed answer key, run them with zero wallet friction for
          students, and score immediately and deterministically once the key is revealed.
        </p>
        <div className="hero-badges">
          <Badge tone="accent">No wallet for students</Badge>
          <Badge tone="success">Commit-reveal answer key</Badge>
          <Badge tone="neutral">On-chain certificates</Badge>
        </div>
      </section>

      <WalletCard />

      <TileGrid>
        <TileButton
          icon="plus"
          title="Create a new session"
          description="Set signers, threshold, questions, and the answer-key commitment."
          onClick={() => navigate("/create")}
        />
        <TileButton
          icon="grid"
          title="Open an existing session"
          description={recent ? `Last: ${recent.slice(0, 10)}...` : "Watch or act on a session by pubkey."}
          onClick={() => document.getElementById("open-session-input")?.focus()}
        />
      </TileGrid>

      <section className="card">
        <h2>Open an existing session</h2>
        <p className="hint">
          Paste a session pubkey to watch or act on it (e.g. as a signer or candidate on someone else's session).
        </p>
        <div className="row wrap">
          <input
            id="open-session-input"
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
            Last session: <code>{recent}</code>
          </p>
        )}
      </section>
    </>
  );
}
