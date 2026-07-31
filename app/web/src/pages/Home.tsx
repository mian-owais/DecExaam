import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { PublicKey } from "@solana/web3.js";
import WalletCard from "../components/WalletCard";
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
      <WalletCard />

      <section className="card">
        <h2>Create a new test session</h2>
        <p className="hint">Sets up signers, threshold, questions, and the answer-key commitment. Your connected wallet becomes the authority.</p>
        <button onClick={() => navigate("/create")}>Create session</button>
      </section>

      <section className="card">
        <h2>Open an existing session</h2>
        <p className="hint">Paste a session pubkey to watch or act on it (e.g. as a signer or candidate on someone else's session).</p>
        <div className="row wrap">
          <input value={pdaInput} onChange={(e) => setPdaInput(e.target.value)} placeholder="session pubkey" />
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
